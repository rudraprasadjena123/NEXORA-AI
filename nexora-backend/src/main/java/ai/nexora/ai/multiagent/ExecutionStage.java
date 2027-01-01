package ai.nexora.ai.multiagent;

import java.util.List;

/**
 * One deterministic stage node in a multi-agent execution DAG.
 */
public record ExecutionStage(
        int stageIndex,
        String stageName,
        int roundNumber,
        boolean parallel,
        List<StageSlot> slots,
        boolean requiresPeerOutputs,
        boolean finalSynthesisStage
) {
    public record StageSlot(
            int agentSlot,
            AgentRoleKey roleKey,
            String purpose
    ) {}
}
