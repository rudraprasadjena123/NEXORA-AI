package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.ExecutionStage.StageSlot;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * Deterministic stage-graph blueprints mapping (strategy, agentCount) to bounded ExecutionStages.
 *
 * Phase 5.2 implements:
 * - PARALLEL with 2 agents (2 calls, 1 round) and 4 agents (4 calls, 1 round + Final Judge stage).
 * - DEBATE with 2 agents (4 calls, 2 rounds) and 4 agents (6 calls, 2 rounds + Final Judge stage).
 *
 * Adding 6- and 8-agent matrices or SEQUENTIAL/CONSENSUS/RESEARCH_ASSISTED later only
 * requires adding blueprint definitions here — zero changes to MultiAgentCoordinator.
 */
@Component
public class StrategyBlueprint {

    public List<ExecutionStage> buildStages(ExecutionStrategy strategy, int agentCount) {
        if (strategy == null) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Execution strategy is required.");
        }
        if (!strategy.isImplemented()) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Strategy " + strategy.name() + " is not yet enabled in Phase 5.2.");
        }
        return switch (strategy) {
            case PARALLEL -> buildParallel(agentCount);
            case DEBATE -> buildDebate(agentCount);
            default -> throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Strategy " + strategy.name() + " is not yet enabled.");
        };
    }

    private List<ExecutionStage> buildParallel(int agentCount) {
        return switch (agentCount) {
            case 2 -> List.of(
                    new ExecutionStage(
                            0, "Independent Analysis", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Primary structured analysis"),
                                    new StageSlot(2, AgentRoleKey.CRITICAL_REVIEWER, "Independent critique & edge cases")
                            ),
                            false, false)
            );
            case 4 -> List.of(
                    new ExecutionStage(
                            0, "Independent Perspectives", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Structured logical analysis"),
                                    new StageSlot(2, AgentRoleKey.DEVELOPER, "Concrete technical implementation"),
                                    new StageSlot(3, AgentRoleKey.CRITICAL_REVIEWER, "Risks & counterarguments")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Final Synthesis", 1, false,
                            List.of(
                                    new StageSlot(4, AgentRoleKey.FINAL_JUDGE, "Synthesizes perspectives and flags disagreements")
                            ),
                            true, true)
            );
            default -> throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Unsupported agentCount " + agentCount + " for PARALLEL (supported in Phase 5.2: 2, 4).");
        };
    }

    private List<ExecutionStage> buildDebate(int agentCount) {
        return switch (agentCount) {
            case 2 -> List.of(
                    new ExecutionStage(
                            0, "Opening Positions", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Opening analytical position"),
                                    new StageSlot(2, AgentRoleKey.CRITICAL_REVIEWER, "Opening critical position")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Cross-Critique & Rebuttal", 2, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Rebuttal addressing critical review"),
                                    new StageSlot(2, AgentRoleKey.CRITICAL_REVIEWER, "Follow-up critique of opening analysis")
                            ),
                            true, false)
            );
            case 4 -> List.of(
                    new ExecutionStage(
                            0, "Opening Positions", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Opening analytical position"),
                                    new StageSlot(2, AgentRoleKey.STRATEGIST, "Opening strategic trade-offs"),
                                    new StageSlot(3, AgentRoleKey.CRITICAL_REVIEWER, "Opening adversarial critique")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Bounded Rebuttal Round", 2, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Rebuttal integrating strategic and critical points"),
                                    new StageSlot(3, AgentRoleKey.CRITICAL_REVIEWER, "Rebuttal testing proposed trade-offs")
                            ),
                            true, false),
                    new ExecutionStage(
                            2, "Final Verdict", 2, false,
                            List.of(
                                    new StageSlot(4, AgentRoleKey.FINAL_JUDGE, "Final verdict, consensus, and disagreements")
                            ),
                            true, true)
            );
            default -> throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Unsupported agentCount " + agentCount + " for DEBATE (supported in Phase 5.2: 2, 4).");
        };
    }
}
