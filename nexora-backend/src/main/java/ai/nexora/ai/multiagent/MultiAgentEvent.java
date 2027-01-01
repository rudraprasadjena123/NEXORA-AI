package ai.nexora.ai.multiagent;

import ai.nexora.entity.MultiAgentSession;

import java.util.List;

/**
 * Typed internal lifecycle events emitted by MultiAgentCoordinator.
 * Phase 5.3's SSE controller can attach directly to these events without changing the engine.
 */
public sealed interface MultiAgentEvent permits
        MultiAgentEvent.SessionStarted,
        MultiAgentEvent.StageStarted,
        MultiAgentEvent.StageCompleted,
        MultiAgentEvent.AgentStarted,
        MultiAgentEvent.AgentCompleted,
        MultiAgentEvent.AgentSkipped,
        MultiAgentEvent.AgentError,
        MultiAgentEvent.SessionFinished {

    String sessionId();

    record SessionStarted(
            String sessionId,
            String conversationId,
            String messageId,
            ExecutionPlan.Plan plan
    ) implements MultiAgentEvent {}

    record StageStarted(
            String sessionId,
            int stageIndex,
            String stageName,
            int roundNumber
    ) implements MultiAgentEvent {}

    record StageCompleted(
            String sessionId,
            int stageIndex,
            String stageName,
            long durationMs
    ) implements MultiAgentEvent {}

    record AgentStarted(
            String sessionId,
            String executionId,
            int agentSlot,
            AgentRoleKey roleKey,
            String modelCode,
            String providerKey,
            int stageIndex,
            int roundNumber
    ) implements MultiAgentEvent {}

    record AgentCompleted(
            String sessionId,
            String executionId,
            int agentSlot,
            AgentRoleKey roleKey,
            String modelCode,
            String status,
            long latencyMs,
            Integer inputTokens,
            Integer outputTokens,
            CostEstimate cost,
            boolean fallbackUsed,
            String citationLabel
    ) implements MultiAgentEvent {}

    record AgentSkipped(
            String sessionId,
            String executionId,
            int agentSlot,
            AgentRoleKey roleKey,
            String reason
    ) implements MultiAgentEvent {}

    record AgentError(
            String sessionId,
            String executionId,
            int agentSlot,
            AgentRoleKey roleKey,
            String errorCode,
            String message
    ) implements MultiAgentEvent {}

    record SessionFinished(
            String sessionId,
            MultiAgentSession.Status status,
            int callsExecuted,
            int quotaCharged,
            int inputTokensTotal,
            int outputTokensTotal,
            CostEstimate cost,
            String finalAnswer,
            String uncertaintyNotes,
            List<String> warnings
    ) implements MultiAgentEvent {}
}
