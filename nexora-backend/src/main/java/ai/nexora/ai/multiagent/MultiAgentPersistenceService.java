package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.ExecutionPlan.Plan;
import ai.nexora.entity.AgentEvidenceLink;
import ai.nexora.entity.AgentExecution;
import ai.nexora.entity.Conversation;
import ai.nexora.entity.MultiAgentSession;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AgentEvidenceLinkRepository;
import ai.nexora.repository.AgentExecutionRepository;
import ai.nexora.repository.ConversationRepository;
import ai.nexora.repository.MultiAgentSessionRepository;
import ai.nexora.repository.UploadedDocumentRepository;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.QuotaService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;

/**
 * Owner-scoped persistence service for multi-agent sessions, agent executions, and evidence links.
 * Enforces strict user isolation on every lookup, creation, listing, and deletion (cross-user IDs return 404).
 */
@Service
public class MultiAgentPersistenceService {

    public record SessionDetail(
            MultiAgentSession session,
            List<AgentExecution> executions,
            List<AgentEvidenceLink> evidenceLinks
    ) {}

    public record FinalizationPayload(
            MultiAgentSession.Status status,
            int callsExecuted,
            int roundsExecuted,
            int inputTokensTotal,
            int outputTokensTotal,
            CostEstimate actualCost,
            String finalAnswer,
            String uncertaintyNotes,
            String errorSummary,
            long durationMs,
            List<AgentExecution> executions,
            List<EvidenceTracer.TrackedLink> evidenceLinks
    ) {}

    private final MultiAgentSessionRepository sessionRepository;
    private final AgentExecutionRepository executionRepository;
    private final AgentEvidenceLinkRepository evidenceLinkRepository;
    private final ConversationRepository conversationRepository;
    private final UploadedDocumentRepository documentRepository;
    private final ConversationPersistenceService conversationPersistenceService;
    private final QuotaService quotaService;
    private final ObjectMapper objectMapper;

    public MultiAgentPersistenceService(
            MultiAgentSessionRepository sessionRepository,
            AgentExecutionRepository executionRepository,
            AgentEvidenceLinkRepository evidenceLinkRepository,
            ConversationRepository conversationRepository,
            UploadedDocumentRepository documentRepository,
            ConversationPersistenceService conversationPersistenceService,
            QuotaService quotaService,
            ObjectMapper objectMapper) {
        this.sessionRepository = sessionRepository;
        this.executionRepository = executionRepository;
        this.evidenceLinkRepository = evidenceLinkRepository;
        this.conversationRepository = conversationRepository;
        this.documentRepository = documentRepository;
        this.conversationPersistenceService = conversationPersistenceService;
        this.quotaService = quotaService;
        this.objectMapper = objectMapper;
    }

    /**
     * Verifies ownership of optional conversationId and documentId BEFORE reserving quota or launching any agent.
     * Cross-user or nonexistent IDs return 404 to prevent ID enumeration.
     */
    @Transactional(readOnly = true)
    public void verifyScopeOwnership(ExecutionPrincipal principal) {
        if (principal == null || principal.userId() == null || principal.userId().isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authenticated user is required.");
        }
        if (principal.allowedConversationId() != null && !principal.allowedConversationId().isBlank()) {
            conversationRepository
                    .findByIdAndUserIdAndDeletedAtIsNull(principal.allowedConversationId().trim(), principal.userId())
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Conversation not found."));
        }
        if (principal.allowedDocumentId() != null && !principal.allowedDocumentId().isBlank()) {
            documentRepository
                    .findByIdAndUserId(principal.allowedDocumentId().trim(), principal.userId())
                    .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Document not found."));
        }
    }

    /**
     * Checks for an existing owner-scoped session created with the same clientRequestId.
     */
    @Transactional(readOnly = true)
    public Optional<SessionDetail> findByClientRequestId(String userId, String clientRequestId) {
        String scopedKey = hashScopedIdempotencyKey(userId, clientRequestId);
        if (scopedKey == null) {
            return Optional.empty();
        }
        return sessionRepository.findByIdempotencyKeyAndUserId(scopedKey, userId)
                .map(s -> new SessionDetail(
                        s,
                        executionRepository.findBySessionIdOrderByStageIndexAscRoundNumberAscAgentSlotAsc(s.getId()),
                        evidenceLinkRepository.findBySessionIdOrderByCreatedAtAsc(s.getId())));
    }

    /**
     * Creates the conversation turn (if needed) and persists the initial RUNNING MultiAgentSession.
     */
    @Transactional
    public MultiAgentSession createRunningSession(
            ExecutionPrincipal principal,
            String prompt,
            Plan plan,
            String clientRequestId) {

        verifyScopeOwnership(principal);

        ConversationPersistenceService.PersistedTurn turn = conversationPersistenceService.startOrReuseTurn(
                principal.userId(),
                principal.allowedConversationId(),
                prompt,
                "reasoning",
                Conversation.Mode.MULTI_AGENT,
                principal.allowedDocumentId(),
                clientRequestId);

        MultiAgentSession session = new MultiAgentSession();
        session.setConversationId(turn.conversationId());
        session.setMessageId(turn.messageId());
        session.setUserId(principal.userId());
        session.setIdempotencyKey(hashScopedIdempotencyKey(principal.userId(), clientRequestId));
        session.setStrategy(plan.strategy().toEntityStrategy());
        session.setStatus(MultiAgentSession.Status.RUNNING);
        session.setRequestedAgents((short) plan.agentCount());
        session.setMaxCalls(plan.maxCalls());
        session.setCallsExecuted(0);
        session.setMaxRounds((short) plan.maxRounds());
        session.setRoundsExecuted((short) 0);
        session.setTokenBudget(plan.tokenBudget());
        session.setMaxDurationMs((int) Math.min(Integer.MAX_VALUE, plan.maxSessionDurationMs()));
        session.setEstimatedCostUsd(plan.costEstimate().authoritativeAmount());
        session.setActualCostUsd(null);
        session.setCostStatus(plan.costEstimate().status());
        session.setQuotaReserved(plan.quotaUnitsReserved());
        session.setQuotaCharged(0);
        session.setPlanJson(writeJsonOrFallback(plan, "{}"));
        session.setStartedAt(Instant.now());
        return sessionRepository.saveAndFlush(session);
    }

    /**
     * Persists all executions, evidence links, terminal session state, usage logs,
     * monthly token rollup, and reconciles unused quota (1 quota unit per actual call).
     */
    @Transactional
    public SessionDetail finalizeSession(String userId, String sessionId, FinalizationPayload payload) {
        MultiAgentSession session = sessionRepository.findByIdAndUserId(sessionId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Multi-agent session not found."));

        // Persist root executions first, then child executions ordered by stage to satisfy self-referencing FK on MySQL 8.4
        List<AgentExecution> savedExecutions;
        if (payload.executions() == null || payload.executions().isEmpty()) {
            savedExecutions = List.of();
        } else {
            List<AgentExecution> roots = payload.executions().stream()
                    .filter(e -> e.getParentExecutionId() == null)
                    .toList();
            List<AgentExecution> children = payload.executions().stream()
                    .filter(e -> e.getParentExecutionId() != null)
                    .sorted(java.util.Comparator.comparingInt(AgentExecution::getStageIndex)
                            .thenComparingInt(AgentExecution::getRoundNumber)
                            .thenComparingInt(AgentExecution::getAgentSlot))
                    .toList();
            savedExecutions = new java.util.ArrayList<>(payload.executions().size());
            if (!roots.isEmpty()) {
                savedExecutions.addAll(executionRepository.saveAllAndFlush(roots));
            }
            for (AgentExecution child : children) {
                savedExecutions.add(executionRepository.saveAndFlush(child));
            }
        }

        List<AgentEvidenceLink> savedLinks = List.of();
        if (payload.evidenceLinks() != null && !payload.evidenceLinks().isEmpty()) {
            List<AgentEvidenceLink> rows = payload.evidenceLinks().stream().map(tl -> {
                AgentEvidenceLink link = new AgentEvidenceLink();
                link.setSessionId(session.getId());
                link.setAgentExecutionId(tl.agentExecutionId());
                link.setSourceType(tl.sourceType());
                link.setSourceId(tl.sourceId());
                link.setCitationLabel(tl.citationLabel());
                return link;
            }).toList();
            savedLinks = evidenceLinkRepository.saveAllAndFlush(rows);
        }

        // Reconcile daily quota: strictly 1 unit per model call actually executed
        int quotaCharged = quotaService.releaseUnusedQuota(
                userId, session.getQuotaReserved(), payload.callsExecuted());

        // Update monthly token rollup (never fakes $0 for unknown cost)
        CostEstimate actualCost = payload.actualCost() == null ? CostEstimate.unknown() : payload.actualCost();
        quotaService.recordMonthlyTokenUsage(
                userId,
                payload.inputTokensTotal(),
                payload.outputTokensTotal(),
                actualCost.authoritativeAmount());

        // Record per-execution telemetry in usage_logs for calls that actually ran
        for (AgentExecution exec : savedExecutions) {
            if (exec.getStatus() == AgentExecution.Status.SKIPPED
                    || exec.getStatus() == AgentExecution.Status.BUDGET_EXCEEDED) {
                continue;
            }
            quotaService.logUsage(
                    userId,
                    exec.getProviderId(),
                    exec.getModelId(),
                    UsageLog.RequestType.MULTI_AGENT,
                    mapUsageOutcome(exec.getStatus()),
                    exec.getInputTokens(),
                    exec.getOutputTokens(),
                    exec.getLatencyMs() == null ? null : exec.getLatencyMs().longValue(),
                    exec.getEstimatedCostUsd(),
                    exec.getErrorMessage());
        }

        session.setStatus(payload.status());
        session.setCallsExecuted(Math.max(0, payload.callsExecuted()));
        session.setRoundsExecuted((short) Math.max(0, payload.roundsExecuted()));
        session.setInputTokensTotal(Math.max(0, payload.inputTokensTotal()));
        session.setOutputTokensTotal(Math.max(0, payload.outputTokensTotal()));
        session.setActualCostUsd(actualCost.authoritativeAmount());
        session.setCostStatus(actualCost.status());
        session.setQuotaCharged(quotaCharged);
        session.setFinalAnswer(payload.finalAnswer());
        session.setUncertaintyNotes(payload.uncertaintyNotes());
        session.setErrorSummary(payload.errorSummary());
        session.setCompletedAt(Instant.now());
        session.setDurationMs((int) Math.min(Integer.MAX_VALUE, Math.max(0L, payload.durationMs())));
        MultiAgentSession savedSession = sessionRepository.saveAndFlush(session);

        return new SessionDetail(savedSession, savedExecutions, savedLinks);
    }

    @Transactional(readOnly = true)
    public Page<MultiAgentSession> listSessions(String userId, String conversationId, Pageable pageable) {
        if (conversationId != null && !conversationId.isBlank()) {
            return sessionRepository.findByUserIdAndConversationIdOrderByCreatedAtDesc(
                    userId, conversationId.trim(), pageable);
        }
        return sessionRepository.findByUserIdOrderByCreatedAtDesc(userId, pageable);
    }

    @Transactional(readOnly = true)
    public SessionDetail getSessionDetail(String userId, String sessionId) {
        MultiAgentSession session = sessionRepository.findByIdAndUserId(sessionId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Multi-agent session not found."));
        return new SessionDetail(
                session,
                executionRepository.findBySessionIdOrderByStageIndexAscRoundNumberAscAgentSlotAsc(session.getId()),
                evidenceLinkRepository.findBySessionIdOrderByCreatedAtAsc(session.getId()));
    }

    @Transactional
    public void deleteSession(String userId, String sessionId) {
        MultiAgentSession session = sessionRepository.findByIdAndUserId(sessionId, userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Multi-agent session not found."));
        if (session.getStatus() == MultiAgentSession.Status.RUNNING
                || session.getStatus() == MultiAgentSession.Status.PLANNING) {
            throw new ApiException(HttpStatus.CONFLICT,
                    "Cannot delete a session while it is running. Cancel it first.");
        }
        sessionRepository.delete(session);
    }

    public static String hashSha256(String raw) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest((raw == null ? "" : raw).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable.", ex);
        }
    }

    String hashScopedIdempotencyKey(String userId, String clientRequestId) {
        if (clientRequestId == null || clientRequestId.isBlank()) {
            return null;
        }
        return hashSha256(userId + ":" + clientRequestId.trim());
    }

    private UsageLog.Outcome mapUsageOutcome(AgentExecution.Status status) {
        return switch (status) {
            case SUCCESS -> UsageLog.Outcome.SUCCESS;
            case PARTIAL -> UsageLog.Outcome.PARTIAL;
            case CANCELLED -> UsageLog.Outcome.CANCELLED;
            case TIMEOUT -> UsageLog.Outcome.TIMEOUT;
            case RATE_LIMITED -> UsageLog.Outcome.RATE_LIMITED;
            default -> UsageLog.Outcome.ERROR;
        };
    }

    private String writeJsonOrFallback(Object value, String fallback) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception ex) {
            return fallback;
        }
    }
}
