package ai.nexora.service;

import ai.nexora.ai.judge.AiJudgeEngine;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.entity.AiModelEntity;
import ai.nexora.entity.Conversation;
import ai.nexora.entity.Disagreement;
import ai.nexora.entity.Message;
import ai.nexora.entity.ModelResponse;
import ai.nexora.entity.ResponseEvaluation;
import ai.nexora.entity.User;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AiModelRepository;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.repository.DisagreementRepository;
import ai.nexora.repository.MessageRepository;
import ai.nexora.repository.ModelResponseRepository;
import ai.nexora.repository.ResponseEvaluationRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;

import java.lang.reflect.Field;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class ConversationPersistenceServiceTest {

    private final ConversationRepository conversationRepository = mock(ConversationRepository.class);
    private final MessageRepository messageRepository = mock(MessageRepository.class);
    private final ModelResponseRepository modelResponseRepository = mock(ModelResponseRepository.class);
    private final ResponseEvaluationRepository evaluationRepository = mock(ResponseEvaluationRepository.class);
    private final DisagreementRepository disagreementRepository = mock(DisagreementRepository.class);
    private final AiModelRepository modelRepository = mock(AiModelRepository.class);
    private final AiProviderRepository providerRepository = mock(AiProviderRepository.class);
    private final UserAccountService userAccountService = mock(UserAccountService.class);
    private final ObjectMapper objectMapper = new ObjectMapper();

    private final ConversationPersistenceService service = new ConversationPersistenceService(
            conversationRepository,
            messageRepository,
            modelResponseRepository,
            evaluationRepository,
            disagreementRepository,
            modelRepository,
            providerRepository,
            userAccountService,
            objectMapper
    );

    @Test
    void scopedIdempotencyHashDiffersAcrossUsersForSameClientKey() {
        String keyA = service.hashScopedIdempotencyKey("user-a", "same-key");
        String keyB = service.hashScopedIdempotencyKey("user-b", "same-key");
        assertNotNull(keyA);
        assertEquals(64, keyA.length());
        assertNotEquals(keyA, keyB);
        assertNull(service.hashScopedIdempotencyKey("user-a", "   "));
    }

    @Test
    void startOrReuseTurnReusesMessageForSameUserAndRejectsCrossUser() throws Exception {
        String scopedKey = service.hashScopedIdempotencyKey("user-a", "req-1");
        Message existing = new Message();
        setField(existing, "id", "msg-1");
        existing.setConversationId("conv-a");
        existing.setIdempotencyKey(scopedKey);

        Conversation convA = new Conversation();
        setField(convA, "id", "conv-a");
        convA.setTitle("Test");
        convA.setMode(Conversation.Mode.ARENA);

        when(messageRepository.findByIdempotencyKey(scopedKey)).thenReturn(Optional.of(existing));
        when(conversationRepository.findByIdAndUserIdAndDeletedAtIsNull("conv-a", "user-a"))
                .thenReturn(Optional.of(convA));

        var reused = service.startOrReuseTurn(
                "user-a", null, "Prompt", "general", Conversation.Mode.ARENA, null, "req-1");
        assertTrue(reused.reused());
        assertEquals("conv-a", reused.conversationId());
        assertEquals("msg-1", reused.messageId());
        verify(messageRepository, never()).saveAndFlush(any());
    }

    @Test
    void persistModelResponsesDeduplicatesAndSkipsUnseededModels() throws Exception {
        Conversation conv = new Conversation();
        setField(conv, "id", "conv-1");
        Message msg = new Message();
        setField(msg, "id", "msg-1");
        msg.setConversationId("conv-1");

        ModelResponse existing = new ModelResponse();
        setField(existing, "id", "resp-existing");
        existing.setMessageId("msg-1");
        existing.setModelId("db-model-1");
        existing.setRoundNumber((short) 1);

        AiModelEntity seeded = new AiModelEntity();
        setField(seeded, "id", "db-model-1");
        setField(seeded, "modelCode", "gemini-3.5-flash-lite");

        when(messageRepository.findById("msg-1")).thenReturn(Optional.of(msg));
        when(conversationRepository.findByIdAndUserIdAndDeletedAtIsNull("conv-1", "user-a"))
                .thenReturn(Optional.of(conv));
        when(modelResponseRepository.findByMessageIdOrderByRoundNumberAscCreatedAtAsc("msg-1"))
                .thenReturn(List.of(existing));
        when(modelRepository.findByModelCode("gemini-3.5-flash-lite")).thenReturn(Optional.of(seeded));
        when(modelRepository.findByModelCode("unseeded-runtime-model")).thenReturn(Optional.empty());

        service.persistModelResponses("user-a", "msg-1", 1, List.of(
                new AIProvider.ProviderResponse("gemini", "gemini-3.5-flash-lite", "PARTIAL", "partial text",
                        null, null, 120L, 10, 5, true, null, true, false),
                new AIProvider.ProviderResponse("custom", "unseeded-runtime-model", "SUCCESS", "skip me",
                        null, null, 50L, 1, 1)
        ));

        ArgumentCaptor<ModelResponse> captor = ArgumentCaptor.forClass(ModelResponse.class);
        verify(modelResponseRepository, times(1)).save(captor.capture());
        assertEquals("resp-existing", captor.getValue().getId());
        assertEquals(ModelResponse.Status.PARTIAL, captor.getValue().getStatus());
        assertEquals("partial text", captor.getValue().getResponseText());
    }

    @Test
    void persistEvaluationStoresEvaluationAndLinkedDisagreements() throws Exception {
        Conversation conv = new Conversation();
        setField(conv, "id", "conv-1");
        Message msg = new Message();
        setField(msg, "id", "msg-1");
        msg.setConversationId("conv-1");

        AiModelEntity judgeModel = new AiModelEntity();
        setField(judgeModel, "id", "db-judge");
        setField(judgeModel, "modelCode", "gemini-3.5-flash-lite");

        ModelResponse r1 = new ModelResponse();
        setField(r1, "id", "resp-1");
        r1.setModelId("db-judge");
        r1.setRoundNumber((short) 1);

        when(messageRepository.findById("msg-1")).thenReturn(Optional.of(msg));
        when(conversationRepository.findByIdAndUserIdAndDeletedAtIsNull("conv-1", "user-a"))
                .thenReturn(Optional.of(conv));
        when(modelRepository.findByModelCode("gemini-3.5-flash-lite")).thenReturn(Optional.of(judgeModel));
        when(modelResponseRepository.findByMessageIdOrderByRoundNumberAscCreatedAtAsc("msg-1"))
                .thenReturn(List.of(r1));
        when(evaluationRepository.saveAndFlush(any(ResponseEvaluation.class))).thenAnswer(inv -> {
            ResponseEvaluation ev = inv.getArgument(0);
            setField(ev, "id", "eval-1");
            return ev;
        });

        AiJudgeEngine.JudgeEvaluationResult parsed = new AiJudgeEngine.JudgeEvaluationResult(
                "gemini-3.5-flash-lite",
                "Gemini 3.5 Flash Lite",
                "JUDGE",
                List.of("Both cite ACID"),
                List.of(new AiJudgeEngine.DisagreementItem(
                        "Scaling model", "HIGH", "CONTRADICTION",
                        List.of("gemini-3.5-flash-lite"), "Conflicting scaling notes", "Verify benchmarks")),
                List.of(new AiJudgeEngine.RubricEntry(
                        "Gemini", "High", "Good", "Sound", "Clear", "Solid", "Cost breakdown")),
                "Use PostgreSQL when strong transactions matter.",
                "Benchmarks vary.",
                AiJudgeEngine.DISCLAIMER,
                210L,
                "SUCCESS"
        );

        String evalId = service.persistEvaluation(
                "user-a", "msg-1", "gemini-3.5-flash-lite", ResponseEvaluation.EvaluationType.JUDGE, parsed);
        assertEquals("eval-1", evalId);

        ArgumentCaptor<Disagreement> dCaptor = ArgumentCaptor.forClass(Disagreement.class);
        verify(disagreementRepository, times(1)).save(dCaptor.capture());
        assertEquals("eval-1", dCaptor.getValue().getEvaluationId());
        assertEquals("resp-1", dCaptor.getValue().getModelAResponseId());
        assertEquals(Disagreement.Severity.HIGH, dCaptor.getValue().getSeverity());
        assertEquals(Disagreement.DisagreementType.CONTRADICTION, dCaptor.getValue().getDisagreementType());
    }

    @Test
    void getConversationDetailThrows404ForOtherUser() {
        when(conversationRepository.findByIdAndUserIdAndDeletedAtIsNull("conv-a", "user-b"))
                .thenReturn(Optional.empty());
        ApiException ex = assertThrows(ApiException.class,
                () -> service.getConversationDetail("user-b", "conv-a"));
        assertEquals(HttpStatus.NOT_FOUND, ex.getStatus());
    }

    @Test
    void startOrReuseTurnCreatesNewConversationWhenNoneProvided() throws Exception {
        User user = new User();
        setField(user, "id", "user-a");
        when(userAccountService.getActiveUserOrThrow("user-a")).thenReturn(user);
        when(conversationRepository.saveAndFlush(any(Conversation.class))).thenAnswer(inv -> {
            Conversation c = inv.getArgument(0);
            setField(c, "id", "conv-new");
            return c;
        });
        when(messageRepository.saveAndFlush(any(Message.class))).thenAnswer(inv -> {
            Message m = inv.getArgument(0);
            setField(m, "id", "msg-new");
            return m;
        });

        var turn = service.startOrReuseTurn(
                "user-a", null, "Compare databases", "coding", Conversation.Mode.ARENA, null, null);
        assertFalse(turn.reused());
        assertEquals("conv-new", turn.conversationId());
        assertEquals("msg-new", turn.messageId());
    }

    private void setField(Object target, String name, Object value) throws Exception {
        Field f = target.getClass().getDeclaredField(name);
        f.setAccessible(true);
        f.set(target, value);
    }
}
