package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.MultiAgentPersistenceService.FinalizationPayload;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.SessionDetail;
import ai.nexora.entity.*;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.*;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.QuotaService;
import ai.nexora.service.UserAccountService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.TestPropertySource;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.ANY)
@TestPropertySource(properties = {
        "spring.flyway.enabled=false",
        "spring.jpa.hibernate.ddl-auto=create-drop",
        "spring.datasource.url=jdbc:h2:mem:ma_persist_test;MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"
})
class MultiAgentPersistenceAndIsolationTest {

    @Autowired private MultiAgentSessionRepository sessionRepository;
    @Autowired private AgentExecutionRepository executionRepository;
    @Autowired private AgentEvidenceLinkRepository evidenceLinkRepository;
    @Autowired private ConversationRepository conversationRepository;
    @Autowired private MessageRepository messageRepository;
    @Autowired private ModelResponseRepository modelResponseRepository;
    @Autowired private ResponseEvaluationRepository evaluationRepository;
    @Autowired private DisagreementRepository disagreementRepository;
    @Autowired private UploadedDocumentRepository documentRepository;
    @Autowired private AiModelRepository modelRepository;
    @Autowired private AiProviderRepository providerRepository;
    @Autowired private DailyUserQuotaRepository quotaRepository;
    @Autowired private SubscriptionRepository subscriptionRepository;
    @Autowired private UsageLogRepository usageLogRepository;
    @Autowired private UserMonthlyTokenUsageRepository monthlyTokenUsageRepository;
    @Autowired private UserRepository userRepository;

    private User userA;
    private User userB;
    private Conversation convA;
    private QuotaService quotaService;
    private MultiAgentPersistenceService persistenceService;

    @BeforeEach
    void setUp() {
        userA = createUser("user-a@example.com", "fb-a");
        userB = createUser("user-b@example.com", "fb-b");

        convA = new Conversation();
        convA.setUser(userA);
        convA.setTitle("User A Session");
        convA.setMode(Conversation.Mode.MULTI_AGENT);
        convA = conversationRepository.saveAndFlush(convA);

        UserAccountService userAccountService = mock(UserAccountService.class);
        when(userAccountService.getActiveUserOrThrow(userA.getId())).thenReturn(userA);
        when(userAccountService.getActiveUserOrThrow(userB.getId())).thenReturn(userB);

        quotaService = new QuotaService(
                quotaRepository, subscriptionRepository, usageLogRepository,
                providerRepository, modelRepository, monthlyTokenUsageRepository,
                10, 1_000L);

        ConversationPersistenceService convPersistence = new ConversationPersistenceService(
                conversationRepository, messageRepository, modelResponseRepository,
                evaluationRepository, disagreementRepository, modelRepository,
                providerRepository, userAccountService, new ObjectMapper());

        persistenceService = new MultiAgentPersistenceService(
                sessionRepository, executionRepository, evidenceLinkRepository,
                conversationRepository, documentRepository, convPersistence,
                quotaService, new ObjectMapper());
    }

    @Test
    void enforcesStrictUserIsolationOnConversationReadListAndDelete() {
        // User B cannot attach to User A's conversation
        ApiException scopeEx = assertThrows(ApiException.class, () ->
                persistenceService.verifyScopeOwnership(
                        new ExecutionPrincipal(userB.getId(), convA.getId(), null)));
        assertEquals(HttpStatus.NOT_FOUND, scopeEx.getStatus());

        // Create session owned by User A
        ExecutionPlan.Plan plan = new ExecutionPlan.Plan(
                ExecutionStrategy.PARALLEL, 2, List.of(),
                2, 2, 1, 2000, 30_000L, 15_000L, 30, 1, 2, CostEstimate.unknown(), List.of());
        MultiAgentSession sessionA = persistenceService.createRunningSession(
                new ExecutionPrincipal(userA.getId(), convA.getId(), null),
                "Private question", plan, "req-key-1");

        // User B cannot read, list, or delete User A's session
        ApiException getEx = assertThrows(ApiException.class, () ->
                persistenceService.getSessionDetail(userB.getId(), sessionA.getId()));
        assertEquals(HttpStatus.NOT_FOUND, getEx.getStatus());

        assertTrue(persistenceService.listSessions(userB.getId(), null, PageRequest.of(0, 10)).isEmpty());

        ApiException delEx = assertThrows(ApiException.class, () ->
                persistenceService.deleteSession(userB.getId(), sessionA.getId()));
        assertEquals(HttpStatus.NOT_FOUND, delEx.getStatus());

        // Cannot delete RUNNING session even as owner
        ApiException runningDel = assertThrows(ApiException.class, () ->
                persistenceService.deleteSession(userA.getId(), sessionA.getId()));
        assertEquals(HttpStatus.CONFLICT, runningDel.getStatus());
    }

    @Test
    void persistsTwoRolesSharingSameModelInSameRoundWithoutCollisionAndReconcilesQuota() {
        // Reserve 4 units, execute only 2 -> final charged = 2, daily used = 2
        int reserved = quotaService.reserveQuota(userA.getId(), 4);
        assertEquals(4, reserved);
        assertEquals(4, quotaService.getDailyUsed(userA.getId()));

        ExecutionPlan.Plan plan = new ExecutionPlan.Plan(
                ExecutionStrategy.PARALLEL, 2, List.of(),
                2, 4, 1, 2000, 30_000L, 15_000L, 30, 1, 4, CostEstimate.unknown(), List.of());
        MultiAgentSession session = persistenceService.createRunningSession(
                new ExecutionPrincipal(userA.getId(), convA.getId(), null),
                "Same model roles", plan, "same-model-1");

        AgentExecution exec1 = makeExec(session.getId(), 1, "ANALYST", 0, 1, "shared-model");
        AgentExecution exec2 = makeExec(session.getId(), 2, "CRITICAL_REVIEWER", 0, 1, "shared-model");

        SessionDetail detail = persistenceService.finalizeSession(
                userA.getId(), session.getId(),
                new FinalizationPayload(
                        MultiAgentSession.Status.COMPLETED, 2, 1, 300, 200,
                        CostEstimate.unknown(), "Combined answer [A1] [A2]", null, null, 120L,
                        List.of(exec1, exec2),
                        List.of(new EvidenceTracer.TrackedLink(
                                null, AgentEvidenceLink.SourceType.AGENT_EXECUTION, exec1.getId(), "[A1]"))));

        assertEquals(2, detail.executions().size(), "Two roles on the same model in the same round must both persist.");
        assertEquals(1, detail.evidenceLinks().size());
        assertEquals(2, detail.session().getQuotaCharged());
        assertEquals(2, quotaService.getDailyUsed(userA.getId()), "Unused 2 reserved quota units must be refunded.");
        assertEquals(MultiAgentSession.CostStatus.UNKNOWN, detail.session().getCostStatus());
        assertNull(detail.session().getActualCostUsd(), "Unknown cost must remain NULL, never $0.");

        // Monthly token budget enforcement (default 1000L in test)
        assertEquals(500L, quotaService.getMonthlyTokensUsed(userA.getId()));
        quotaService.ensureWithinMonthlyTokenBudget(userA.getId(), 400L);
        ApiException budgetEx = assertThrows(ApiException.class, () ->
                quotaService.ensureWithinMonthlyTokenBudget(userA.getId(), 600L));
        assertEquals(HttpStatus.TOO_MANY_REQUESTS, budgetEx.getStatus());

        // Safe delete after completion
        persistenceService.deleteSession(userA.getId(), session.getId());
        assertTrue(sessionRepository.findByIdAndUserId(session.getId(), userA.getId()).isEmpty());
    }

    private User createUser(String email, String firebaseUid) {
        User u = new User();
        u.setEmail(email);
        u.setFullName(firebaseUid);
        u.setFirebaseUid(firebaseUid);
        u.setEmailVerified(true);
        return userRepository.saveAndFlush(u);
    }

    private AgentExecution makeExec(String sessionId, int slot, String role, int stage, int round, String modelId) {
        AgentExecution e = new AgentExecution();
        e.setId(UUID.randomUUID().toString());
        e.setSessionId(sessionId);
        e.setAgentSlot((short) slot);
        e.setRoleKey(role);
        e.setStageIndex((short) stage);
        e.setRoundNumber((short) round);
        e.setProviderId("gemini");
        e.setModelId(modelId);
        e.setStatus(AgentExecution.Status.SUCCESS);
        e.setSystemPromptVersion("v1.0");
        e.setInputSummaryHash("0".repeat(64));
        e.setOutputText("output for " + role);
        e.setInputTokens(150);
        e.setOutputTokens(100);
        e.setCostStatus(MultiAgentSession.CostStatus.UNKNOWN);
        e.setEstimatedCostUsd(null);
        return e;
    }
}
