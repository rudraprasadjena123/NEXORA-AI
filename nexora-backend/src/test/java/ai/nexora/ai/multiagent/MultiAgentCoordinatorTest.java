package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.ExecutionPlan.MultiAgentRequest;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.FinalizationPayload;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.SessionDetail;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.CancellationToken;
import ai.nexora.ai.provider.AIProvider.ModelMetadata;
import ai.nexora.ai.provider.AIProvider.ProviderHealth;
import ai.nexora.ai.provider.AIProvider.ProviderRequest;
import ai.nexora.ai.provider.AIProvider.ProviderResponse;
import ai.nexora.ai.provider.AIProvider.StreamEvent;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.entity.AgentExecution;
import ai.nexora.entity.MultiAgentSession;
import ai.nexora.repository.AiModelRepository;
import ai.nexora.service.QuotaService;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class MultiAgentCoordinatorTest {

    @Test
    void debateFourAgentsRunsBoundedRoundsPassesContextAndChargesOneQuotaUnitPerCall() {
        AtomicInteger callCounter = new AtomicInteger();
        AIProvider p1 = stubProvider("p1", "m1", req -> {
            callCounter.incrementAndGet();
            String body = req.prompt().contains("<agent_output")
                    ? "Revised answer referencing peers"
                    : "Opening analysis";
            return new ProviderResponse("p1", req.modelCode(), "SUCCESS", body, null, null, 12L, 40, 30);
        });
        AIProvider p2 = stubProvider("p2", "m2", req -> {
            callCounter.incrementAndGet();
            return new ProviderResponse("p2", req.modelCode(), "SUCCESS", "Strategic trade-offs", null, null, 14L, 45, 35);
        });
        AIProvider p3 = stubProvider("p3", "m3", req -> {
            callCounter.incrementAndGet();
            return new ProviderResponse("p3", req.modelCode(), "SUCCESS", "Critical review risks", null, null, 11L, 38, 28);
        });
        AIProvider p4 = stubProvider("p4", "m4", req -> {
            callCounter.incrementAndGet();
            assertTrue(req.prompt().contains("<agent_output"), "Final Judge must receive peer outputs.");
            return new ProviderResponse("p4", req.modelCode(), "SUCCESS", "Final Verdict [A1] [A2]", null, null, 15L, 90, 60);
        });

        Harness h = buildHarness(List.of(p1, p2, p3, p4), 0);
        MultiAgentCoordinator.ExecutionResult result = h.coordinator.execute(
                new ExecutionPrincipal("user-a", null, null),
                new MultiAgentRequest("Should we use microservices?", ExecutionStrategy.DEBATE, 4,
                        null, null, false, List.of(), null, null),
                new CancellationToken(),
                null);

        assertEquals(MultiAgentSession.Status.COMPLETED, result.status());
        assertEquals(6, callCounter.get(), "DEBATE with 4 agents must execute exactly 6 calls.");
        assertEquals(6, result.callsExecuted());
        assertEquals(6, result.quotaCharged(), "Must charge strictly 1 quota unit per actual model call.");
        assertEquals(2, result.roundsExecuted());
        assertEquals(MultiAgentSession.CostStatus.UNKNOWN, result.cost().status());
        assertEquals("unknown", result.cost().display());
        assertTrue(result.finalAnswer().contains("Final Verdict"));
        assertFalse(result.evidenceLinks().isEmpty(), "Evidence links must trace final answer back to executions.");
        assertEquals(0, h.registry.activeCount(), "Active session must be unregistered on finish.");

        verify(h.quotaService).reserveQuota("user-a", 6);
        h.router.shutdown();
    }

    @Test
    void partialFailureContinuesAndReturnsPartialStatusWithUncertaintyNotes() {
        AIProvider good = stubProvider("good", "m-good", req ->
                new ProviderResponse("good", req.modelCode(), "SUCCESS", "Solid perspective", null, null, 10L, 20, 20));
        AIProvider failing = stubProvider("bad", "m-bad", req ->
                new ProviderResponse("bad", req.modelCode(), "ERROR", null, "UPSTREAM_ERROR", "502 Bad Gateway", 5L, null, null, false, null, false, false));

        Harness h = buildHarness(List.of(good, failing), 0);
        MultiAgentCoordinator.ExecutionResult result = h.coordinator.execute(
                new ExecutionPrincipal("user-a", null, null),
                new MultiAgentRequest("Explain CAP theorem", ExecutionStrategy.PARALLEL, 2,
                        null, null, false, List.of(), null, null),
                new CancellationToken(),
                null);

        assertEquals(MultiAgentSession.Status.PARTIAL, result.status());
        assertEquals(2, result.callsExecuted());
        assertNotNull(result.finalAnswer());
        assertTrue(result.finalAnswer().contains("Solid perspective"));
        assertNotNull(result.uncertaintyNotes());
        assertTrue(result.executions().stream().anyMatch(e -> e.getStatus() == AgentExecution.Status.ERROR));
        assertTrue(result.executions().stream().anyMatch(e -> e.getStatus() == AgentExecution.Status.SUCCESS));
        h.router.shutdown();
    }

    @Test
    void allPrimaryAgentsFailingReturnsFailedStatus() {
        AIProvider fail1 = stubProvider("p1", "m1", req ->
                new ProviderResponse("p1", req.modelCode(), "ERROR", null, "UPSTREAM_ERROR", "down", 5L, null, null));
        AIProvider fail2 = stubProvider("p2", "m2", req ->
                new ProviderResponse("p2", req.modelCode(), "TIMEOUT", null, "TIMEOUT", "timed out", 5L, null, null));

        Harness h = buildHarness(List.of(fail1, fail2), 0);
        MultiAgentCoordinator.ExecutionResult result = h.coordinator.execute(
                new ExecutionPrincipal("user-a", null, null),
                new MultiAgentRequest("Test prompt", ExecutionStrategy.DEBATE, 2,
                        null, null, false, List.of(), null, null),
                new CancellationToken(),
                null);

        assertEquals(MultiAgentSession.Status.FAILED, result.status());
        assertEquals(2, result.callsExecuted(), "Debate Round 2 must NOT run when all Round 1 agents failed.");
        assertEquals(2, result.quotaCharged(), "Only the 2 calls actually launched may be charged.");
        h.router.shutdown();
    }

    @Test
    void cancellationPreventsSubsequentRoundAndOwnerIsolationBlocksForeignCancel() {
        ActiveSessionRegistry registry = new ActiveSessionRegistry();
        CancellationToken token = new CancellationToken();
        registry.register("sess-1", "owner-a", token);

        // Cross-user cancellation MUST fail
        assertFalse(registry.cancel("attacker-b", "sess-1"));
        assertFalse(token.isCancelled());
        assertTrue(registry.cancel("owner-a", "sess-1"));
        assertTrue(token.isCancelled());
        // Cancellation is idempotent for the owner
        assertTrue(registry.cancel("owner-a", "sess-1"));
        assertTrue(token.isCancelled());

        // Mid-debate cancellation (after both Round 1 providers have started) stops Round 2 completely
        AtomicInteger calls = new AtomicInteger();
        java.util.concurrent.CountDownLatch bothRound1Started = new java.util.concurrent.CountDownLatch(2);
        CancellationToken runToken = new CancellationToken();
        AIProvider p1 = stubProvider("p1", "m1", req -> {
            calls.incrementAndGet();
            bothRound1Started.countDown();
            awaitLatch(bothRound1Started);
            runToken.cancel();
            return new ProviderResponse("p1", req.modelCode(), "SUCCESS", "Round 1 text", null, null, 5L, 20, 15);
        });
        AIProvider p2 = stubProvider("p2", "m2", req -> {
            calls.incrementAndGet();
            bothRound1Started.countDown();
            awaitLatch(bothRound1Started);
            return new ProviderResponse("p2", req.modelCode(), "SUCCESS", "Round 1 other", null, null, 5L, 20, 15);
        });

        Harness h = buildHarness(List.of(p1, p2), 0);
        MultiAgentCoordinator.ExecutionResult result = h.coordinator.execute(
                new ExecutionPrincipal("owner-a", null, null),
                new MultiAgentRequest("Debate topic", ExecutionStrategy.DEBATE, 2,
                        null, null, false, List.of(), null, null),
                runToken,
                null);

        assertEquals(MultiAgentSession.Status.CANCELLED, result.status());
        assertEquals(2, calls.get(), "Round 2 must be cancelled and never call providers.");
        assertEquals(2, result.quotaCharged());
        // Both Round 2 slots must be recorded consistently with CANCELLED status
        List<AgentExecution> round2Execs = result.executions().stream()
                .filter(e -> e.getRoundNumber() == 2)
                .toList();
        assertEquals(2, round2Execs.size(), "Skipped Round 2 slots must be persisted as CANCELLED.");
        assertTrue(round2Execs.stream().allMatch(e -> e.getStatus() == AgentExecution.Status.CANCELLED));
        verify(h.quotaService).reserveQuota("owner-a", 4);
        h.router.shutdown();
    }

    @Test
    void cancellationBeforeStartPreventsProviderInvocationAndRecordsCancelledSlot() {
        AtomicInteger calls = new AtomicInteger();
        CancellationToken alreadyCancelled = new CancellationToken();
        alreadyCancelled.cancel();

        AIProvider p1 = stubProvider("p1", "m1", req -> {
            calls.incrementAndGet();
            return new ProviderResponse("p1", req.modelCode(), "SUCCESS", "should not run", null, null, 5L, 10, 10);
        });
        AIProvider p2 = stubProvider("p2", "m2", req -> {
            calls.incrementAndGet();
            return new ProviderResponse("p2", req.modelCode(), "SUCCESS", "should not run", null, null, 5L, 10, 10);
        });

        Harness h = buildHarness(List.of(p1, p2), 0);
        MultiAgentCoordinator.ExecutionResult result = h.coordinator.execute(
                new ExecutionPrincipal("owner-a", null, null),
                new MultiAgentRequest("Debate topic", ExecutionStrategy.DEBATE, 2,
                        null, null, false, List.of(), null, null),
                alreadyCancelled,
                null);

        assertEquals(MultiAgentSession.Status.CANCELLED, result.status());
        assertEquals(0, calls.get(), "No provider call may start after cancellation.");
        assertEquals(0, result.callsExecuted());
        assertEquals(0, result.quotaCharged());
        assertFalse(result.executions().isEmpty());
        assertTrue(result.executions().stream().allMatch(e -> e.getStatus() == AgentExecution.Status.CANCELLED));
        h.router.shutdown();
    }

    private static void awaitLatch(java.util.concurrent.CountDownLatch latch) {
        try {
            if (!latch.await(5, java.util.concurrent.TimeUnit.SECONDS)) {
                throw new IllegalStateException("Timed out waiting for parallel Round 1 providers to start.");
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while synchronizing Round 1 start.", ex);
        }
    }

    private Harness buildHarness(List<AIProvider> providers, int maxFallbacks) {
        AiModelRepository modelRepo = mock(AiModelRepository.class);
        when(modelRepo.findByModelCode(anyString())).thenReturn(Optional.empty());

        ModelRouter router = new ModelRouter(providers, 8);
        MultiAgentProperties props = MultiAgentProperties.defaults();
        props.setMaxFallbacksPerSlot(maxFallbacks);
        props.setMaxTotalCalls(10);

        QuotaService quotaService = mock(QuotaService.class);
        when(quotaService.reserveQuota(anyString(), anyInt())).thenAnswer(inv -> inv.getArgument(1));

        MultiAgentPersistenceService persistence = mock(MultiAgentPersistenceService.class);
        ActiveSessionRegistry registry = new ActiveSessionRegistry();

        AtomicReference<MultiAgentSession> sessionRef = new AtomicReference<>();
        when(persistence.createRunningSession(any(), anyString(), any(), any())).thenAnswer(inv -> {
            ExecutionPrincipal principal = inv.getArgument(0);
            ExecutionPlan.Plan plan = inv.getArgument(2);
            MultiAgentSession s = new MultiAgentSession();
            s.setId("sess-test-1");
            s.setConversationId("conv-1");
            s.setMessageId("msg-1");
            s.setUserId(principal.userId());
            s.setStrategy(plan.strategy().toEntityStrategy());
            s.setStatus(MultiAgentSession.Status.RUNNING);
            s.setRequestedAgents((short) plan.agentCount());
            s.setMaxCalls(plan.maxCalls());
            s.setMaxRounds((short) plan.maxRounds());
            s.setTokenBudget(plan.tokenBudget());
            s.setMaxDurationMs((int) plan.maxSessionDurationMs());
            s.setQuotaReserved(plan.quotaUnitsReserved());
            s.setCostStatus(plan.costEstimate().status());
            sessionRef.set(s);
            return s;
        });

        when(persistence.finalizeSession(anyString(), anyString(), any(FinalizationPayload.class))).thenAnswer(inv -> {
            FinalizationPayload payload = inv.getArgument(2);
            MultiAgentSession s = sessionRef.get();
            s.setStatus(payload.status());
            s.setCallsExecuted(payload.callsExecuted());
            s.setRoundsExecuted((short) payload.roundsExecuted());
            s.setInputTokensTotal(payload.inputTokensTotal());
            s.setOutputTokensTotal(payload.outputTokensTotal());
            s.setQuotaCharged(Math.min(s.getQuotaReserved(), payload.callsExecuted()));
            s.setFinalAnswer(payload.finalAnswer());
            s.setUncertaintyNotes(payload.uncertaintyNotes());
            s.setCostStatus(payload.actualCost().status());
            s.setActualCostUsd(payload.actualCost().authoritativeAmount());
            List<ai.nexora.entity.AgentEvidenceLink> links = payload.evidenceLinks().stream().map(tl -> {
                ai.nexora.entity.AgentEvidenceLink row = new ai.nexora.entity.AgentEvidenceLink();
                row.setSessionId(s.getId());
                row.setAgentExecutionId(tl.agentExecutionId());
                row.setSourceType(tl.sourceType());
                row.setSourceId(tl.sourceId());
                row.setCitationLabel(tl.citationLabel());
                return row;
            }).toList();
            return new SessionDetail(s, payload.executions(), links);
        });

        MultiAgentCoordinator coordinator = new MultiAgentCoordinator(
                new ExecutionPlanBuilder(
                        new StrategyBlueprint(),
                        new AgentRoleRegistry(),
                        router,
                        new CostEstimatorService(modelRepo),
                        props),
                new AgentRoleRegistry(),
                router,
                new CostEstimatorService(modelRepo),
                quotaService,
                persistence,
                registry,
                props);

        return new Harness(coordinator, router, quotaService, registry);
    }

    private record Harness(
            MultiAgentCoordinator coordinator,
            ModelRouter router,
            QuotaService quotaService,
            ActiveSessionRegistry registry) {}

    private static AIProvider stubProvider(
            String key,
            String modelCode,
            java.util.function.Function<ProviderRequest, ProviderResponse> handler) {
        return new AIProvider() {
            @Override public String providerKey() { return key; }
            @Override public boolean isConfigured() { return true; }
            @Override public List<ModelMetadata> listModels() {
                return List.of(new ModelMetadata(modelCode, modelCode, 128000, List.of("reasoning", "coding"),
                        false, true, true, "unknown", modelCode));
            }
            @Override public ProviderHealth checkAvailability() {
                return new ProviderHealth(key, "HEALTHY", "ok");
            }
            @Override public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
                return CompletableFuture.completedFuture(handler.apply(request));
            }
            @Override public CompletableFuture<ProviderResponse> stream(ProviderRequest request, Consumer<StreamEvent> listener) {
                return generate(request);
            }
        };
    }
}
