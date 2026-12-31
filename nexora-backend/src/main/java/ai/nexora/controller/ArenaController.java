package ai.nexora.controller;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.CancellationToken;
import ai.nexora.ai.provider.AIProvider.ProviderRequest;
import ai.nexora.ai.provider.AIProvider.StreamEvent;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.ai.router.ModelRouter.RoutingCriteria;
import ai.nexora.dto.ApiDtos.ArenaRequest;
import ai.nexora.entity.Conversation;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.QuotaService;
import jakarta.annotation.PreDestroy;
import jakarta.validation.Valid;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Multi-agent Arena controller containing zero provider-specific logic.
 * Supports true concurrent token-by-token SSE streaming with client-disconnect cancellation,
 * synchronous quota/validation checks before opening SSE, and full MySQL turn persistence.
 */
@RestController
@RequestMapping("/api/v1/arena")
public class ArenaController {

    private static final Logger log = LoggerFactory.getLogger(ArenaController.class);

    private final ModelRouter modelRouter;
    private final QuotaService quotaService;
    private final ConversationPersistenceService persistenceService;
    private final ExecutorService streamExecutor = Executors.newVirtualThreadPerTaskExecutor();

    @Autowired
    public ArenaController(
            ModelRouter modelRouter,
            QuotaService quotaService,
            ConversationPersistenceService persistenceService) {
        this.modelRouter = modelRouter;
        this.quotaService = quotaService;
        this.persistenceService = persistenceService;
    }

    /** Backward-compatible constructor for isolated unit tests. */
    public ArenaController(ModelRouter modelRouter, QuotaService quotaService) {
        this(modelRouter, quotaService, null);
    }

    @PreDestroy
    public void shutdown() {
        streamExecutor.shutdownNow();
    }

    @PostMapping("/ask")
    public ResponseEntity<Map<String, Object>> ask(
            @Valid @RequestBody ArenaRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        String userId = principal.userId();
        String prompt = req.prompt().trim();
        String task = (req.taskCategory() == null || req.taskCategory().isBlank()) ? "general" : req.taskCategory().trim();
        boolean fallback = Boolean.TRUE.equals(req.fallbackEnabled());
        List<String> targets = resolveTargets(req, task);
        if (targets.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "No configured AI models are available for this request.");
        }

        int dailyUsed = quotaService.consumeQuota(userId, targets.size());
        int dailyLimit = quotaService.resolveDailyLimit(userId);

        ConversationPersistenceService.PersistedTurn turn = persistenceService == null
                ? null
                : persistenceService.startOrReuseTurn(
                        userId, req.conversationId(), prompt, task, Conversation.Mode.ARENA, null, req.idempotencyKey());

        List<CompletableFuture<AIProvider.ProviderResponse>> futures =
                modelRouter.dispatchByModelIds(targets, prompt, null, 65, fallback, CancellationToken.none());
        List<AIProvider.ProviderResponse> rawResponses = futures.stream()
                .map(CompletableFuture::join)
                .peek(r -> logResponse(userId, UsageLog.RequestType.ARENA, r))
                .toList();

        if (persistenceService != null && turn != null) {
            safePersistResponses(userId, turn.messageId(), 1, rawResponses);
        }

        List<Map<String, Object>> responses = rawResponses.stream()
                .map(this::toFrontendResponse)
                .toList();

        boolean partialFailure = responses.stream().anyMatch(r -> !"SUCCESS".equals(r.get("status")));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("taskCategory", task);
        body.put("routedModels", targets);
        body.put("responses", responses);
        body.put("partialFailure", partialFailure);
        body.put("dailyUsed", dailyUsed);
        body.put("dailyLimit", dailyLimit);
        if (turn != null) {
            body.put("conversationId", turn.conversationId());
            body.put("messageId", turn.messageId());
        }
        return ResponseEntity.ok(body);
    }

    @PostMapping(path = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(
            @Valid @RequestBody ArenaRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        String userId = principal.userId();
        String prompt = req.prompt().trim();
        String task = (req.taskCategory() == null || req.taskCategory().isBlank()) ? "general" : req.taskCategory().trim();
        boolean requireVision = Boolean.TRUE.equals(req.requireVision());
        boolean enableFallback = req.fallbackEnabled() == null || Boolean.TRUE.equals(req.fallbackEnabled());

        // Validate models, quota, and conversation ownership SYNCHRONOUSLY before opening the SSE stream
        // so clients receive real HTTP 400 / 404 / 429 ProblemDetail responses.
        List<String> targets = resolveTargets(req, task);
        if (targets.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "No configured AI models are available for this request.");
        }
        int dailyUsed = quotaService.consumeQuota(userId, targets.size());
        int dailyLimit = quotaService.resolveDailyLimit(userId);
        ConversationPersistenceService.PersistedTurn turn = persistenceService == null
                ? null
                : persistenceService.startOrReuseTurn(
                        userId, req.conversationId(), prompt, task, Conversation.Mode.ARENA, null, req.idempotencyKey());

        SseEmitter emitter = new SseEmitter(120_000L);
        CancellationToken cancellation = new CancellationToken();
        AtomicBoolean emitterClosed = new AtomicBoolean(false);

        emitter.onCompletion(() -> {
            emitterClosed.set(true);
            cancellation.cancel();
        });
        emitter.onTimeout(() -> {
            emitterClosed.set(true);
            cancellation.cancel();
        });
        emitter.onError(ignored -> {
            emitterClosed.set(true);
            cancellation.cancel();
        });

        streamExecutor.submit(() -> {
            try {
                Map<String, Object> metaPayload = new LinkedHashMap<>();
                metaPayload.put("type", "meta");
                metaPayload.put("taskCategory", task);
                metaPayload.put("routedModels", targets);
                metaPayload.put("maxAgents", modelRouter.getMaxAgents());
                metaPayload.put("dailyUsed", dailyUsed);
                metaPayload.put("dailyLimit", dailyLimit);
                if (turn != null) {
                    metaPayload.put("conversationId", turn.conversationId());
                    metaPayload.put("messageId", turn.messageId());
                }
                sendSafe(emitter, emitterClosed, metaPayload);

                ProviderRequest template = new ProviderRequest(
                        "", prompt, null, 65, null, null, requireVision, cancellation);

                List<CompletableFuture<AIProvider.ProviderResponse>> streamTasks =
                        modelRouter.streamByModelIds(targets, template, enableFallback, event -> {
                            switch (event) {
                                case StreamEvent.Start s -> sendSafe(emitter, emitterClosed, Map.of(
                                        "type", "model.start",
                                        "modelId", s.modelCode(),
                                        "provider", s.providerKey(),
                                        "modelDisplayName", s.modelDisplayName()
                                ));
                                case StreamEvent.Delta d -> sendSafe(emitter, emitterClosed, Map.of(
                                        "type", "model.delta",
                                        "modelId", d.modelCode(),
                                        "provider", d.providerKey(),
                                        "chunk", d.chunk()
                                ));
                                case StreamEvent.Usage u -> sendSafe(emitter, emitterClosed, Map.of(
                                        "type", "model.usage",
                                        "modelId", u.modelCode(),
                                        "provider", u.providerKey(),
                                        "inputTokens", u.usage().inputTokens() == null ? 0 : u.usage().inputTokens(),
                                        "outputTokens", u.usage().outputTokens() == null ? 0 : u.usage().outputTokens()
                                ));
                                case StreamEvent.Done done -> sendSafe(emitter, emitterClosed, Map.of(
                                        "type", "model.done",
                                        "response", toFrontendResponse(done.response())
                                ));
                                case StreamEvent.Error err -> {
                                    Map<String, Object> errPayload = new LinkedHashMap<>();
                                    errPayload.put("type", "model.error");
                                    errPayload.put("modelId", err.modelCode());
                                    errPayload.put("provider", err.providerKey());
                                    errPayload.put("errorCode", err.errorCode());
                                    errPayload.put("errorMessage", err.errorMessage());
                                    errPayload.put("retryable", err.retryable());
                                    if (err.partialText() != null && !err.partialText().isEmpty()) {
                                        errPayload.put("partialText", err.partialText());
                                    }
                                    sendSafe(emitter, emitterClosed, errPayload);
                                }
                            }
                        });

                List<AIProvider.ProviderResponse> rawCompleted = streamTasks.stream()
                        .map(CompletableFuture::join)
                        .peek(r -> logResponse(userId, UsageLog.RequestType.ARENA, r))
                        .toList();

                // Always persist final round outcomes (including PARTIAL, CANCELLED, and TIMEOUT)
                if (persistenceService != null && turn != null) {
                    safePersistResponses(userId, turn.messageId(), 1, rawCompleted);
                }

                List<Map<String, Object>> completed = rawCompleted.stream()
                        .map(this::toFrontendResponse)
                        .toList();

                boolean partialFailure = completed.stream().anyMatch(r -> !"SUCCESS".equals(r.get("status")));
                Map<String, Object> resultPayload = new LinkedHashMap<>();
                resultPayload.put("taskCategory", task);
                resultPayload.put("routedModels", targets);
                resultPayload.put("responses", completed);
                resultPayload.put("partialFailure", partialFailure);
                resultPayload.put("dailyUsed", dailyUsed);
                resultPayload.put("dailyLimit", dailyLimit);
                if (turn != null) {
                    resultPayload.put("conversationId", turn.conversationId());
                    resultPayload.put("messageId", turn.messageId());
                }
                sendSafe(emitter, emitterClosed, Map.of(
                        "type", "complete",
                        "result", resultPayload
                ));
                completeSafe(emitter, emitterClosed);
            } catch (ApiException ex) {
                sendSafe(emitter, emitterClosed, Map.of("type", "error", "error", ex.getMessage()));
                completeSafe(emitter, emitterClosed);
            } catch (Exception ex) {
                sendSafe(emitter, emitterClosed, Map.of("type", "error", "error", "Unable to stream Arena responses."));
                completeSafe(emitter, emitterClosed);
            }
        });
        return emitter;
    }

    private void safePersistResponses(
            String userId, String messageId, int round, List<AIProvider.ProviderResponse> responses) {
        try {
            persistenceService.persistModelResponses(userId, messageId, round, responses);
        } catch (Exception ex) {
            log.warn("Failed to persist Arena responses for messageId={}: {}", messageId, ex.getMessage());
        }
    }

    private List<String> resolveTargets(ArenaRequest req, String task) {
        int desired = req.maxAgents() != null
                ? req.maxAgents()
                : (req.modelIds() != null && !req.modelIds().isEmpty() ? req.modelIds().size() : Math.min(3, modelRouter.getMaxAgents()));
        List<String> userSelected = (Boolean.TRUE.equals(req.autoRoute()) || req.modelIds() == null)
                ? List.of()
                : req.modelIds();
        RoutingCriteria criteria = new RoutingCriteria(
                task,
                Boolean.TRUE.equals(req.requireVision()),
                0,
                desired,
                userSelected,
                false
        );
        return modelRouter.selectModels(criteria);
    }

    private void logResponse(String userId, UsageLog.RequestType type, AIProvider.ProviderResponse r) {
        UsageLog.Outcome outcome = switch (r.status()) {
            case "SUCCESS" -> UsageLog.Outcome.SUCCESS;
            case "PARTIAL" -> UsageLog.Outcome.PARTIAL;
            case "CANCELLED" -> UsageLog.Outcome.CANCELLED;
            case "TIMEOUT" -> UsageLog.Outcome.TIMEOUT;
            case "RATE_LIMITED" -> UsageLog.Outcome.RATE_LIMITED;
            default -> UsageLog.Outcome.ERROR;
        };
        quotaService.logUsage(
                userId, r.providerKey(), r.modelCode(), type, outcome,
                r.inputTokens(), r.outputTokens(), r.latencyMs(), r.errorCode());
    }

    private void requirePrincipal(AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }

    private synchronized void sendSafe(SseEmitter emitter, AtomicBoolean emitterClosed, Object payload) {
        if (emitterClosed.get()) {
            return;
        }
        try {
            emitter.send(SseEmitter.event().data(payload));
        } catch (IOException | IllegalStateException ignored) {
            emitterClosed.set(true);
        }
    }

    private synchronized void completeSafe(SseEmitter emitter, AtomicBoolean emitterClosed) {
        if (!emitterClosed.compareAndSet(false, true)) {
            return;
        }
        try {
            emitter.complete();
        } catch (IllegalStateException ignored) {
            // Emitter already completed or timed out concurrently
        }
    }

    private Map<String, Object> toFrontendResponse(AIProvider.ProviderResponse r) {
        String displayName = modelRouter.findModelMetadata(r.modelCode())
                .map(AIProvider.ModelMetadata::displayName)
                .orElse(r.modelCode());
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("modelId", r.modelCode());
        map.put("provider", r.providerKey());
        map.put("modelDisplayName", displayName);
        map.put("status", r.status());
        if (r.text() != null) map.put("text", r.text());
        if (r.errorCode() != null) map.put("errorCode", r.errorCode());
        if (r.errorMessage() != null) map.put("errorMessage", r.errorMessage());
        map.put("latencyMs", r.latencyMs());
        map.put("retryable", r.retryable());
        map.put("partialResponse", r.partialResponse());
        map.put("fallbackUsed", r.fallbackUsed());
        if (r.timeToFirstTokenMs() != null) map.put("timeToFirstTokenMs", r.timeToFirstTokenMs());
        if (r.inputTokens() != null) map.put("inputTokens", r.inputTokens());
        if (r.outputTokens() != null) map.put("outputTokens", r.outputTokens());
        return map;
    }
}
