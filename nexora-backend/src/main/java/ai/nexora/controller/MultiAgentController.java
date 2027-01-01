package ai.nexora.controller;

import ai.nexora.ai.multiagent.CostEstimate;
import ai.nexora.ai.multiagent.ExecutionPlan;
import ai.nexora.ai.multiagent.ExecutionPlan.MultiAgentRequest;
import ai.nexora.ai.multiagent.ExecutionPlan.Plan;
import ai.nexora.ai.multiagent.ExecutionPrincipal;
import ai.nexora.ai.multiagent.ExecutionStrategy;
import ai.nexora.ai.multiagent.MultiAgentCoordinator;
import ai.nexora.ai.multiagent.MultiAgentEvent;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService;
import ai.nexora.ai.multiagent.MultiAgentPersistenceService.SessionDetail;
import ai.nexora.ai.provider.AIProvider.CancellationToken;
import ai.nexora.dto.ApiDtos.PagedResponse;
import ai.nexora.entity.AgentEvidenceLink;
import ai.nexora.entity.AgentExecution;
import ai.nexora.entity.MultiAgentSession;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import jakarta.annotation.PreDestroy;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * REST and live SSE endpoints for NEXORA AI multi-agent orchestration.
 * Supports dry-run planning, synchronous execution, live SSE streaming,
 * owner-verified cancellation, and owner-scoped session history CRUD.
 */
@RestController
@RequestMapping("/api/v1/multi-agent")
public class MultiAgentController {

    private static final Logger log = LoggerFactory.getLogger(MultiAgentController.class);

    private final MultiAgentCoordinator coordinator;
    private final MultiAgentPersistenceService persistenceService;
    private final ExecutorService streamExecutor = Executors.newVirtualThreadPerTaskExecutor();

    public MultiAgentController(
            MultiAgentCoordinator coordinator,
            MultiAgentPersistenceService persistenceService) {
        this.coordinator = coordinator;
        this.persistenceService = persistenceService;
    }

    @PreDestroy
    public void shutdown() {
        streamExecutor.shutdownNow();
    }

    public record MultiAgentApiRequest(
            @NotBlank @Size(min = 1, max = 16000) String prompt,
            @NotNull ExecutionStrategy strategy,
            @Min(2) @Max(8) int agentCount,
            String conversationId,
            String documentId,
            Boolean preferLowCost,
            List<String> modelIds,
            Integer maxTokenBudget,
            Integer maxCalls,
            Long maxDurationMs,
            String clientRequestId
    ) {}

    public record CostDto(
            String status,
            String display,
            BigDecimal minUsd,
            BigDecimal maxUsd,
            BigDecimal amount
    ) {
        static CostDto from(CostEstimate c) {
            if (c == null || !c.isKnown()) {
                return new CostDto("UNKNOWN", CostEstimate.UNKNOWN_DISPLAY, null, null, null);
            }
            return new CostDto(c.status().name(), c.display(), c.minUsd(), c.maxUsd(), c.authoritativeAmount());
        }

        static CostDto fromSession(MultiAgentSession s) {
            if (s.getCostStatus() == MultiAgentSession.CostStatus.ACTUAL && s.getActualCostUsd() != null) {
                CostEstimate actual = CostEstimate.actual(s.getActualCostUsd());
                return from(actual);
            }
            if (s.getCostStatus() == MultiAgentSession.CostStatus.ESTIMATED && s.getEstimatedCostUsd() != null) {
                CostEstimate est = CostEstimate.estimated(s.getEstimatedCostUsd(), s.getEstimatedCostUsd());
                return from(est);
            }
            return from(CostEstimate.unknown());
        }
    }

    public record PlannedSlotDto(
            int agentSlot,
            String roleKey,
            String roleDisplayName,
            String purpose,
            String modelCode,
            String providerKey,
            String systemPromptVersion,
            int maxOutputTokens,
            double temperature,
            boolean modelReused
    ) {
        static PlannedSlotDto from(ExecutionPlan.PlannedSlot s) {
            return new PlannedSlotDto(
                    s.agentSlot(), s.roleKey().name(), s.roleDisplayName(), s.purpose(),
                    s.modelCode(), s.providerKey(), s.systemPromptVersion(),
                    s.maxOutputTokens(), s.temperature(), s.modelReused());
        }
    }

    public record PlannedStageDto(
            int stageIndex,
            String stageName,
            int roundNumber,
            boolean parallel,
            boolean requiresPeerOutputs,
            boolean finalSynthesisStage,
            List<PlannedSlotDto> slots
    ) {
        static PlannedStageDto from(ExecutionPlan.PlannedStage s) {
            return new PlannedStageDto(
                    s.stageIndex(), s.stageName(), s.roundNumber(),
                    s.parallel(), s.requiresPeerOutputs(), s.finalSynthesisStage(),
                    s.slots().stream().map(PlannedSlotDto::from).toList());
        }
    }

    public record PlanDto(
            String strategy,
            int agentCount,
            List<PlannedStageDto> stages,
            int plannedCalls,
            int maxCalls,
            int maxRounds,
            int tokenBudget,
            long maxSessionDurationMs,
            long maxStageDurationMs,
            int perCallTimeoutSeconds,
            int modelReuseCount,
            int quotaUnitsReserved,
            CostDto cost,
            List<String> warnings
    ) {
        static PlanDto from(Plan p) {
            return new PlanDto(
                    p.strategy().name(),
                    p.agentCount(),
                    p.stages().stream().map(PlannedStageDto::from).toList(),
                    p.plannedCalls(),
                    p.maxCalls(),
                    p.maxRounds(),
                    p.tokenBudget(),
                    p.maxSessionDurationMs(),
                    p.maxStageDurationMs(),
                    p.perCallTimeoutSeconds(),
                    p.modelReuseCount(),
                    p.quotaUnitsReserved(),
                    CostDto.from(p.costEstimate()),
                    p.warnings());
        }
    }

    public record AgentExecutionDto(
            String id,
            String sessionId,
            String parentExecutionId,
            int agentSlot,
            String roleKey,
            int stageIndex,
            int roundNumber,
            String providerId,
            String modelId,
            String status,
            String outputText,
            Integer inputTokens,
            Integer outputTokens,
            CostDto cost,
            Integer latencyMs,
            Integer ttftMs,
            boolean fallbackUsed,
            int retryCount,
            String errorCode,
            String errorMessage,
            Instant startedAt,
            Instant completedAt
    ) {
        static AgentExecutionDto from(AgentExecution e) {
            CostDto cost = (e.getCostStatus() == MultiAgentSession.CostStatus.ACTUAL && e.getEstimatedCostUsd() != null)
                    ? CostDto.from(CostEstimate.actual(e.getEstimatedCostUsd()))
                    : (e.getCostStatus() == MultiAgentSession.CostStatus.ESTIMATED && e.getEstimatedCostUsd() != null)
                            ? CostDto.from(CostEstimate.estimated(e.getEstimatedCostUsd(), e.getEstimatedCostUsd()))
                            : CostDto.from(CostEstimate.unknown());
            return new AgentExecutionDto(
                    e.getId(), e.getSessionId(), e.getParentExecutionId(),
                    (int) e.getAgentSlot(), e.getRoleKey(), (int) e.getStageIndex(), (int) e.getRoundNumber(),
                    e.getProviderId(), e.getModelId(), e.getStatus().name(), e.getOutputText(),
                    e.getInputTokens(), e.getOutputTokens(), cost, e.getLatencyMs(), e.getTtftMs(),
                    e.isFallbackUsed(), (int) e.getRetryCount(), e.getErrorCode(), e.getErrorMessage(),
                    e.getStartedAt(), e.getCompletedAt());
        }
    }

    public record EvidenceLinkDto(
            String agentExecutionId,
            String sourceType,
            String sourceId,
            String citationLabel
    ) {
        static EvidenceLinkDto from(AgentEvidenceLink l) {
            return new EvidenceLinkDto(
                    l.getAgentExecutionId(), l.getSourceType().name(), l.getSourceId(), l.getCitationLabel());
        }
    }

    public record SessionSummaryDto(
            String id,
            String conversationId,
            String messageId,
            String strategy,
            String status,
            int requestedAgents,
            int maxCalls,
            int callsExecuted,
            int maxRounds,
            int roundsExecuted,
            int inputTokensTotal,
            int outputTokensTotal,
            int quotaReserved,
            int quotaCharged,
            CostDto cost,
            String finalAnswerPreview,
            Integer durationMs,
            Instant startedAt,
            Instant completedAt,
            Instant createdAt
    ) {
        static SessionSummaryDto from(MultiAgentSession s) {
            String preview = s.getFinalAnswer() == null
                    ? null
                    : (s.getFinalAnswer().length() > 240
                            ? s.getFinalAnswer().substring(0, 240) + "..."
                            : s.getFinalAnswer());
            return new SessionSummaryDto(
                    s.getId(), s.getConversationId(), s.getMessageId(),
                    s.getStrategy().name(), s.getStatus().name(),
                    (int) s.getRequestedAgents(), s.getMaxCalls(), s.getCallsExecuted(),
                    (int) s.getMaxRounds(), (int) s.getRoundsExecuted(),
                    s.getInputTokensTotal(), s.getOutputTokensTotal(),
                    s.getQuotaReserved(), s.getQuotaCharged(),
                    CostDto.fromSession(s), preview, s.getDurationMs(),
                    s.getStartedAt(), s.getCompletedAt(), s.getCreatedAt());
        }
    }

    public record SessionDetailDto(
            String id,
            String conversationId,
            String messageId,
            String strategy,
            String status,
            int requestedAgents,
            int maxCalls,
            int callsExecuted,
            int maxRounds,
            int roundsExecuted,
            int tokenBudget,
            int inputTokensTotal,
            int outputTokensTotal,
            int quotaReserved,
            int quotaCharged,
            CostDto cost,
            String finalAnswer,
            String uncertaintyNotes,
            String errorSummary,
            Integer durationMs,
            Instant startedAt,
            Instant completedAt,
            Instant createdAt,
            List<AgentExecutionDto> executions,
            List<EvidenceLinkDto> evidenceLinks
    ) {
        static SessionDetailDto from(SessionDetail detail) {
            MultiAgentSession s = detail.session();
            return new SessionDetailDto(
                    s.getId(), s.getConversationId(), s.getMessageId(),
                    s.getStrategy().name(), s.getStatus().name(),
                    (int) s.getRequestedAgents(), s.getMaxCalls(), s.getCallsExecuted(),
                    (int) s.getMaxRounds(), (int) s.getRoundsExecuted(),
                    s.getTokenBudget(), s.getInputTokensTotal(), s.getOutputTokensTotal(),
                    s.getQuotaReserved(), s.getQuotaCharged(),
                    CostDto.fromSession(s), s.getFinalAnswer(), s.getUncertaintyNotes(), s.getErrorSummary(),
                    s.getDurationMs(), s.getStartedAt(), s.getCompletedAt(), s.getCreatedAt(),
                    detail.executions().stream().map(AgentExecutionDto::from).toList(),
                    detail.evidenceLinks().stream().map(EvidenceLinkDto::from).toList());
        }

        static SessionDetailDto fromResult(MultiAgentCoordinator.ExecutionResult r) {
            return new SessionDetailDto(
                    r.sessionId(), r.conversationId(), r.messageId(),
                    r.strategy().name(), r.status().name(),
                    r.agentCount(), r.callsExecuted(), r.callsExecuted(),
                    r.roundsExecuted(), r.roundsExecuted(),
                    0, r.inputTokensTotal(), r.outputTokensTotal(),
                    r.quotaCharged(), r.quotaCharged(),
                    CostDto.from(r.cost()), r.finalAnswer(), r.uncertaintyNotes(), null,
                    null, null, null, null,
                    r.executions().stream().map(AgentExecutionDto::from).toList(),
                    r.evidenceLinks().stream()
                            .map(l -> new EvidenceLinkDto(
                                    l.agentExecutionId(), l.sourceType().name(), l.sourceId(), l.citationLabel()))
                            .toList());
        }
    }

    @PostMapping("/plan")
    public ResponseEntity<PlanDto> previewPlan(
            @Valid @RequestBody MultiAgentApiRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        Plan plan = coordinator.estimate(toPrincipal(principal, req), toDomainRequest(req));
        return ResponseEntity.ok(PlanDto.from(plan));
    }

    @PostMapping("/run")
    public ResponseEntity<SessionDetailDto> run(
            @Valid @RequestBody MultiAgentApiRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        MultiAgentCoordinator.ExecutionResult result = coordinator.execute(
                toPrincipal(principal, req), toDomainRequest(req), new CancellationToken(), null);
        return ResponseEntity.ok(SessionDetailDto.fromResult(result));
    }

    @PostMapping(path = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(
            @Valid @RequestBody MultiAgentApiRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        ExecutionPrincipal execPrincipal = toPrincipal(principal, req);
        MultiAgentRequest domainReq = toDomainRequest(req);

        // Validate ownership, strategy, agent count, hard limits, and healthy model availability
        // SYNCHRONOUSLY so callers receive real HTTP 400 / 404 / 503 ProblemDetail responses.
        coordinator.estimate(execPrincipal, domainReq);

        SseEmitter emitter = new SseEmitter(150_000L);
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
                coordinator.execute(execPrincipal, domainReq, cancellation, event ->
                        sendSafe(emitter, emitterClosed, toEventPayload(event)));
                completeSafe(emitter, emitterClosed);
            } catch (ApiException ex) {
                Map<String, Object> err = new LinkedHashMap<>();
                err.put("type", "error");
                err.put("status", ex.getStatus().value());
                err.put("error", ex.getMessage());
                sendSafe(emitter, emitterClosed, err);
                completeSafe(emitter, emitterClosed);
            } catch (Exception ex) {
                log.warn("Multi-agent stream failed for userId={}: {}", principal.userId(), ex.getMessage());
                sendSafe(emitter, emitterClosed, Map.of(
                        "type", "error",
                        "status", HttpStatus.INTERNAL_SERVER_ERROR.value(),
                        "error", "Multi-agent execution failed unexpectedly."));
                completeSafe(emitter, emitterClosed);
            }
        });

        return emitter;
    }

    @PostMapping("/sessions/{id}/cancel")
    public ResponseEntity<Map<String, Object>> cancelSession(
            @PathVariable String id,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        boolean cancelled = coordinator.cancelActiveSession(principal.userId(), id.trim());
        if (!cancelled) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok(Map.of("cancelled", true, "sessionId", id.trim()));
    }

    @GetMapping("/sessions")
    public ResponseEntity<PagedResponse<SessionSummaryDto>> listSessions(
            @AuthenticationPrincipal AuthenticatedUser principal,
            @RequestParam(required = false) String conversationId,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        requirePrincipal(principal);
        int safePage = Math.max(0, page);
        int safeSize = Math.min(50, Math.max(1, size));
        Page<MultiAgentSession> result = persistenceService.listSessions(
                principal.userId(), conversationId, PageRequest.of(safePage, safeSize));
        List<SessionSummaryDto> content = result.getContent().stream()
                .map(SessionSummaryDto::from)
                .toList();
        return ResponseEntity.ok(new PagedResponse<>(
                content, result.getNumber(), result.getSize(), result.getTotalElements(), result.getTotalPages()));
    }

    @GetMapping("/sessions/{id}")
    public ResponseEntity<SessionDetailDto> getSession(
            @PathVariable String id,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        SessionDetail detail = persistenceService.getSessionDetail(principal.userId(), id.trim());
        return ResponseEntity.ok(SessionDetailDto.from(detail));
    }

    @DeleteMapping("/sessions/{id}")
    public ResponseEntity<Map<String, Object>> deleteSession(
            @PathVariable String id,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);
        persistenceService.deleteSession(principal.userId(), id.trim());
        return ResponseEntity.ok(Map.of("deleted", true));
    }

    private ExecutionPrincipal toPrincipal(AuthenticatedUser principal, MultiAgentApiRequest req) {
        String convId = (req.conversationId() == null || req.conversationId().isBlank()) ? null : req.conversationId().trim();
        String docId = (req.documentId() == null || req.documentId().isBlank()) ? null : req.documentId().trim();
        return new ExecutionPrincipal(principal.userId(), convId, docId);
    }

    private MultiAgentRequest toDomainRequest(MultiAgentApiRequest req) {
        return new MultiAgentRequest(
                req.prompt(),
                req.strategy(),
                req.agentCount(),
                req.conversationId(),
                req.documentId(),
                Boolean.TRUE.equals(req.preferLowCost()),
                req.modelIds() == null ? List.of() : req.modelIds(),
                req.maxTokenBudget(),
                req.maxCalls(),
                req.maxDurationMs(),
                req.clientRequestId());
    }

    private Map<String, Object> toEventPayload(MultiAgentEvent event) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("sessionId", event.sessionId());
        switch (event) {
            case MultiAgentEvent.SessionStarted s -> {
                map.put("type", "session.started");
                map.put("conversationId", s.conversationId());
                map.put("messageId", s.messageId());
                map.put("plan", PlanDto.from(s.plan()));
            }
            case MultiAgentEvent.StageStarted s -> {
                map.put("type", "stage.started");
                map.put("stageIndex", s.stageIndex());
                map.put("stageName", s.stageName());
                map.put("roundNumber", s.roundNumber());
            }
            case MultiAgentEvent.StageCompleted s -> {
                map.put("type", "stage.completed");
                map.put("stageIndex", s.stageIndex());
                map.put("stageName", s.stageName());
                map.put("durationMs", s.durationMs());
            }
            case MultiAgentEvent.AgentStarted a -> {
                map.put("type", "agent.started");
                map.put("executionId", a.executionId());
                map.put("agentSlot", a.agentSlot());
                map.put("roleKey", a.roleKey().name());
                map.put("modelCode", a.modelCode());
                map.put("providerKey", a.providerKey());
                map.put("stageIndex", a.stageIndex());
                map.put("roundNumber", a.roundNumber());
            }
            case MultiAgentEvent.AgentCompleted a -> {
                map.put("type", "agent.completed");
                map.put("executionId", a.executionId());
                map.put("agentSlot", a.agentSlot());
                map.put("roleKey", a.roleKey().name());
                map.put("modelCode", a.modelCode());
                map.put("status", a.status());
                map.put("latencyMs", a.latencyMs());
                if (a.inputTokens() != null) map.put("inputTokens", a.inputTokens());
                if (a.outputTokens() != null) map.put("outputTokens", a.outputTokens());
                map.put("cost", CostDto.from(a.cost()));
                map.put("fallbackUsed", a.fallbackUsed());
                if (a.citationLabel() != null) map.put("citationLabel", a.citationLabel());
            }
            case MultiAgentEvent.AgentSkipped a -> {
                map.put("type", "agent.skipped");
                map.put("executionId", a.executionId());
                map.put("agentSlot", a.agentSlot());
                map.put("roleKey", a.roleKey().name());
                map.put("reason", a.reason());
            }
            case MultiAgentEvent.AgentError a -> {
                map.put("type", "agent.error");
                map.put("executionId", a.executionId());
                map.put("agentSlot", a.agentSlot());
                map.put("roleKey", a.roleKey().name());
                map.put("errorCode", a.errorCode());
                map.put("message", a.message());
            }
            case MultiAgentEvent.SessionFinished f -> {
                map.put("type", "session.finished");
                map.put("status", f.status().name());
                map.put("callsExecuted", f.callsExecuted());
                map.put("quotaCharged", f.quotaCharged());
                map.put("inputTokensTotal", f.inputTokensTotal());
                map.put("outputTokensTotal", f.outputTokensTotal());
                map.put("cost", CostDto.from(f.cost()));
                if (f.finalAnswer() != null) map.put("finalAnswer", f.finalAnswer());
                if (f.uncertaintyNotes() != null) map.put("uncertaintyNotes", f.uncertaintyNotes());
                map.put("warnings", f.warnings());
            }
        }
        return map;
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
}
