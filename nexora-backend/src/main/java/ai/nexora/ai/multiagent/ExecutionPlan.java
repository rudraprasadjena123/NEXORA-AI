package ai.nexora.ai.multiagent;

import java.util.List;

/**
 * Immutable request, execution plan, and execution result records for the core multi-agent engine.
 */
public final class ExecutionPlan {

    private ExecutionPlan() {}

    public record MultiAgentRequest(
            String prompt,
            ExecutionStrategy strategy,
            int agentCount,
            String conversationId,
            String documentId,
            boolean preferLowCost,
            List<String> userSelectedModelIds,
            Integer requestedMaxTokenBudget,
            Integer requestedMaxCalls,
            Long requestedMaxDurationMs,
            String clientRequestId
    ) {
        public MultiAgentRequest(
                String prompt,
                ExecutionStrategy strategy,
                int agentCount,
                String conversationId,
                String documentId,
                boolean preferLowCost,
                List<String> userSelectedModelIds,
                Integer requestedMaxTokenBudget,
                String clientRequestId) {
            this(prompt, strategy, agentCount, conversationId, documentId, preferLowCost,
                    userSelectedModelIds, requestedMaxTokenBudget, null, null, clientRequestId);
        }
    }

    public record PlannedSlot(
            int agentSlot,
            AgentRoleKey roleKey,
            String roleDisplayName,
            String purpose,
            String modelCode,
            String providerKey,
            String systemPromptVersion,
            int maxOutputTokens,
            double temperature,
            boolean modelReused
    ) {}

    public record PlannedStage(
            int stageIndex,
            String stageName,
            int roundNumber,
            boolean parallel,
            boolean requiresPeerOutputs,
            boolean finalSynthesisStage,
            List<PlannedSlot> slots
    ) {}

    public record Plan(
            ExecutionStrategy strategy,
            int agentCount,
            List<PlannedStage> stages,
            int plannedCalls,
            int maxCalls,
            int maxRounds,
            int tokenBudget,
            long maxSessionDurationMs,
            long maxStageDurationMs,
            int perCallTimeoutSeconds,
            int modelReuseCount,
            int quotaUnitsReserved,
            CostEstimate costEstimate,
            List<String> warnings
    ) {}
}
