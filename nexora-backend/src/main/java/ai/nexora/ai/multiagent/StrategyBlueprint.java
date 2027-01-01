package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.ExecutionStage.StageSlot;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * Deterministic stage-graph blueprints mapping (strategy, agentCount) to bounded ExecutionStages.
 *
 * Supports all 5 strategies across 2, 4, 6, and 8 agent configurations:
 * - PARALLEL: independent concurrent perspectives (+ optional Final Judge synthesis)
 * - DEBATE: bounded 2-round opening positions + cross-critique rebuttal (+ Final Judge)
 * - SEQUENTIAL: ordered chain where each agent refines prior outputs
 * - CONSENSUS: parallel drafts followed by verification/synthesis consensus round
 * - RESEARCH_ASSISTED: Researcher grounding stage followed by multi-role analysis & verdict
 */
@Component
public class StrategyBlueprint {

    public List<ExecutionStage> buildStages(ExecutionStrategy strategy, int agentCount) {
        if (strategy == null) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Execution strategy is required.");
        }
        if (!strategy.isImplemented()) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Strategy " + strategy.name() + " is not currently enabled.");
        }
        return switch (strategy) {
            case PARALLEL -> buildParallel(agentCount);
            case DEBATE -> buildDebate(agentCount);
            case SEQUENTIAL -> buildSequential(agentCount);
            case CONSENSUS -> buildConsensus(agentCount);
            case RESEARCH_ASSISTED -> buildResearchAssisted(agentCount);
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
            case 6 -> List.of(
                    new ExecutionStage(
                            0, "Independent Perspectives", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.RESEARCHER, "Key facts, definitions, and open questions"),
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Structured logical decomposition"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Technical design and edge cases"),
                                    new StageSlot(4, AgentRoleKey.STRATEGIST, "Trade-offs and sequencing"),
                                    new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Risks and counterarguments")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Final Synthesis", 1, false,
                            List.of(
                                    new StageSlot(6, AgentRoleKey.FINAL_JUDGE, "Integrates all 5 perspectives and flags disagreements")
                            ),
                            true, true)
            );
            case 8 -> List.of(
                    new ExecutionStage(
                            0, "Independent Perspectives", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.RESEARCHER, "Key facts and evidence gaps"),
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Structured logical analysis"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Concrete technical architecture"),
                                    new StageSlot(4, AgentRoleKey.STRATEGIST, "Strategic trade-offs and phasing"),
                                    new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Adversarial critique and risks"),
                                    new StageSlot(6, AgentRoleKey.FACT_CHECKER, "Claim verification and assumptions audit")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Synthesis Draft", 1, false,
                            List.of(
                                    new StageSlot(7, AgentRoleKey.SYNTHESIZER, "Unifies validated points while preserving disagreements")
                            ),
                            true, false),
                    new ExecutionStage(
                            2, "Final Verdict", 1, false,
                            List.of(
                                    new StageSlot(8, AgentRoleKey.FINAL_JUDGE, "Produces authoritative verdict with citations and uncertainty notes")
                            ),
                            true, true)
            );
            default -> unsupportedCount("PARALLEL", agentCount);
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
            case 6 -> List.of(
                    new ExecutionStage(
                            0, "Opening Positions", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Opening analytical thesis"),
                                    new StageSlot(2, AgentRoleKey.DEVELOPER, "Technical feasibility and constraints"),
                                    new StageSlot(3, AgentRoleKey.STRATEGIST, "Strategic trade-offs and sequencing"),
                                    new StageSlot(4, AgentRoleKey.CRITICAL_REVIEWER, "Opening counterarguments and risks")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Cross-Examination & Audit", 2, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Rebuttal addressing risks and trade-offs"),
                                    new StageSlot(4, AgentRoleKey.CRITICAL_REVIEWER, "Follow-up stress test of revised thesis"),
                                    new StageSlot(5, AgentRoleKey.FACT_CHECKER, "Audits claims across debate positions")
                            ),
                            true, false),
                    new ExecutionStage(
                            2, "Final Verdict", 2, false,
                            List.of(
                                    new StageSlot(6, AgentRoleKey.FINAL_JUDGE, "Adjudicates debate and writes final verdict")
                            ),
                            true, true)
            );
            case 8 -> List.of(
                    new ExecutionStage(
                            0, "Opening Positions", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.RESEARCHER, "Factual grounding and constraints"),
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Opening analytical thesis"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Technical implementation perspective"),
                                    new StageSlot(4, AgentRoleKey.STRATEGIST, "Strategic trade-offs and options"),
                                    new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Adversarial opening critique")
                            ),
                            false, false),
                    new ExecutionStage(
                            1, "Rebuttal, Audit & Synthesis", 2, true,
                            List.of(
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Revised thesis responding to critique"),
                                    new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Second-round critique of trade-offs"),
                                    new StageSlot(6, AgentRoleKey.FACT_CHECKER, "Flags unsupported or disputed claims"),
                                    new StageSlot(7, AgentRoleKey.SYNTHESIZER, "Maps agreements and unresolved tensions")
                            ),
                            true, false),
                    new ExecutionStage(
                            2, "Final Verdict", 2, false,
                            List.of(
                                    new StageSlot(8, AgentRoleKey.FINAL_JUDGE, "Delivers final adjudicated answer with citations")
                            ),
                            true, true)
            );
            default -> unsupportedCount("DEBATE", agentCount);
        };
    }

    private List<ExecutionStage> buildSequential(int agentCount) {
        return switch (agentCount) {
            case 2 -> List.of(
                    new ExecutionStage(0, "Gather Context", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Structure key facts and assumptions")),
                            false, false),
                    new ExecutionStage(1, "Synthesize Answer", 1, false,
                            List.of(new StageSlot(2, AgentRoleKey.SYNTHESIZER, "Produce clear final answer from gathered facts")),
                            true, true)
            );
            case 4 -> List.of(
                    new ExecutionStage(0, "Research", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Outline facts and open questions")),
                            false, false),
                    new ExecutionStage(1, "Analysis", 1, false,
                            List.of(new StageSlot(2, AgentRoleKey.ANALYST, "Build reasoned analysis from research")),
                            true, false),
                    new ExecutionStage(2, "Critical Review", 1, false,
                            List.of(new StageSlot(3, AgentRoleKey.CRITICAL_REVIEWER, "Challenge gaps, risks, and blind spots")),
                            true, false),
                    new ExecutionStage(3, "Final Judgment", 1, false,
                            List.of(new StageSlot(4, AgentRoleKey.FINAL_JUDGE, "Deliver refined final answer resolving critiques")),
                            true, true)
            );
            case 6 -> List.of(
                    new ExecutionStage(0, "Research", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Outline core facts and context")),
                            false, false),
                    new ExecutionStage(1, "Analysis", 1, false,
                            List.of(new StageSlot(2, AgentRoleKey.ANALYST, "Develop structured logical framework")),
                            true, false),
                    new ExecutionStage(2, "Technical Design", 1, false,
                            List.of(new StageSlot(3, AgentRoleKey.DEVELOPER, "Add concrete technical depth and edge cases")),
                            true, false),
                    new ExecutionStage(3, "Critical Review", 1, false,
                            List.of(new StageSlot(4, AgentRoleKey.CRITICAL_REVIEWER, "Identify failure modes and objections")),
                            true, false),
                    new ExecutionStage(4, "Fact Check", 1, false,
                            List.of(new StageSlot(5, AgentRoleKey.FACT_CHECKER, "Verify claims and flag unsupported statements")),
                            true, false),
                    new ExecutionStage(5, "Final Verdict", 1, false,
                            List.of(new StageSlot(6, AgentRoleKey.FINAL_JUDGE, "Produce cohesive, verified final response")),
                            true, true)
            );
            case 8 -> List.of(
                    new ExecutionStage(0, "Research", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Establish factual baseline")),
                            false, false),
                    new ExecutionStage(1, "Analysis", 1, false,
                            List.of(new StageSlot(2, AgentRoleKey.ANALYST, "Decompose problem logically")),
                            true, false),
                    new ExecutionStage(2, "Technical Design", 1, false,
                            List.of(new StageSlot(3, AgentRoleKey.DEVELOPER, "Specify implementation details")),
                            true, false),
                    new ExecutionStage(3, "Strategy", 1, false,
                            List.of(new StageSlot(4, AgentRoleKey.STRATEGIST, "Evaluate trade-offs and phasing")),
                            true, false),
                    new ExecutionStage(4, "Critical Review", 1, false,
                            List.of(new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Red-team assumptions and risks")),
                            true, false),
                    new ExecutionStage(5, "Fact Check", 1, false,
                            List.of(new StageSlot(6, AgentRoleKey.FACT_CHECKER, "Audit concrete claims and evidence")),
                            true, false),
                    new ExecutionStage(6, "Synthesis", 1, false,
                            List.of(new StageSlot(7, AgentRoleKey.SYNTHESIZER, "Combine validated insights")),
                            true, false),
                    new ExecutionStage(7, "Final Verdict", 1, false,
                            List.of(new StageSlot(8, AgentRoleKey.FINAL_JUDGE, "Finalize answer with uncertainties and citations")),
                            true, true)
            );
            default -> unsupportedCount("SEQUENTIAL", agentCount);
        };
    }

    private List<ExecutionStage> buildConsensus(int agentCount) {
        return switch (agentCount) {
            case 2 -> List.of(
                    new ExecutionStage(0, "Independent Proposals", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Propose structured primary answer"),
                                    new StageSlot(2, AgentRoleKey.CRITICAL_REVIEWER, "Propose alternative view and risks")
                            ),
                            false, false),
                    new ExecutionStage(1, "Consensus Reconciliation", 2, false,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.SYNTHESIZER, "Merge shared conclusions and highlight unresolved disagreements")
                            ),
                            true, true)
            );
            case 4 -> List.of(
                    new ExecutionStage(0, "Independent Proposals", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.ANALYST, "Analytical proposal"),
                                    new StageSlot(2, AgentRoleKey.DEVELOPER, "Technical proposal"),
                                    new StageSlot(3, AgentRoleKey.CRITICAL_REVIEWER, "Critical review and caveats")
                            ),
                            false, false),
                    new ExecutionStage(1, "Consensus Verdict", 2, false,
                            List.of(
                                    new StageSlot(4, AgentRoleKey.FINAL_JUDGE, "Build consensus answer and clearly separate disagreements")
                            ),
                            true, true)
            );
            case 6 -> List.of(
                    new ExecutionStage(0, "Independent Proposals", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.RESEARCHER, "Factual foundation"),
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Analytical proposal"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Technical proposal"),
                                    new StageSlot(4, AgentRoleKey.CRITICAL_REVIEWER, "Risks and objections")
                            ),
                            false, false),
                    new ExecutionStage(1, "Consensus Audit", 2, false,
                            List.of(
                                    new StageSlot(5, AgentRoleKey.FACT_CHECKER, "Check which claims have strong agreement vs. weak evidence")
                            ),
                            true, false),
                    new ExecutionStage(2, "Consensus Verdict", 2, false,
                            List.of(
                                    new StageSlot(6, AgentRoleKey.FINAL_JUDGE, "Deliver consensus answer with confidence boundaries")
                            ),
                            true, true)
            );
            case 8 -> List.of(
                    new ExecutionStage(0, "Independent Proposals", 1, true,
                            List.of(
                                    new StageSlot(1, AgentRoleKey.RESEARCHER, "Factual foundation"),
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Analytical proposal"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Technical proposal"),
                                    new StageSlot(4, AgentRoleKey.STRATEGIST, "Strategic trade-offs"),
                                    new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Risks and counterarguments")
                            ),
                            false, false),
                    new ExecutionStage(1, "Verification Audit", 2, false,
                            List.of(
                                    new StageSlot(6, AgentRoleKey.FACT_CHECKER, "Separate verified facts from assumptions")
                            ),
                            true, false),
                    new ExecutionStage(2, "Consensus Synthesis", 2, false,
                            List.of(
                                    new StageSlot(7, AgentRoleKey.SYNTHESIZER, "Unify agreed findings and list open tensions")
                            ),
                            true, false),
                    new ExecutionStage(3, "Consensus Verdict", 2, false,
                            List.of(
                                    new StageSlot(8, AgentRoleKey.FINAL_JUDGE, "Deliver final consensus verdict with explicit uncertainties")
                            ),
                            true, true)
            );
            default -> unsupportedCount("CONSENSUS", agentCount);
        };
    }

    private List<ExecutionStage> buildResearchAssisted(int agentCount) {
        return switch (agentCount) {
            case 2 -> List.of(
                    new ExecutionStage(0, "Research Grounding", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Synthesize provided web evidence and flag gaps")),
                            false, false),
                    new ExecutionStage(1, "Grounded Analysis", 1, false,
                            List.of(new StageSlot(2, AgentRoleKey.ANALYST, "Answer question grounded in research findings")),
                            true, true)
            );
            case 4 -> List.of(
                    new ExecutionStage(0, "Research Grounding", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Organize evidence and cite provided sources")),
                            false, false),
                    new ExecutionStage(1, "Grounded Evaluation", 1, true,
                            List.of(
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Analyze question using grounded evidence"),
                                    new StageSlot(3, AgentRoleKey.CRITICAL_REVIEWER, "Challenge source quality and missing perspectives")
                            ),
                            true, false),
                    new ExecutionStage(2, "Final Verdict", 1, false,
                            List.of(new StageSlot(4, AgentRoleKey.FINAL_JUDGE, "Synthesize grounded answer with citations and caveats")),
                            true, true)
            );
            case 6 -> List.of(
                    new ExecutionStage(0, "Research Grounding", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Organize key facts and source citations")),
                            false, false),
                    new ExecutionStage(1, "Grounded Perspectives", 1, true,
                            List.of(
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Logical analysis anchored to evidence"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Practical technical implications"),
                                    new StageSlot(4, AgentRoleKey.CRITICAL_REVIEWER, "Identify biases and evidence gaps")
                            ),
                            true, false),
                    new ExecutionStage(2, "Fact Verification", 1, false,
                            List.of(new StageSlot(5, AgentRoleKey.FACT_CHECKER, "Verify claims against available evidence")),
                            true, false),
                    new ExecutionStage(3, "Final Verdict", 1, false,
                            List.of(new StageSlot(6, AgentRoleKey.FINAL_JUDGE, "Deliver cited final verdict with uncertainties")),
                            true, true)
            );
            case 8 -> List.of(
                    new ExecutionStage(0, "Research Grounding", 1, false,
                            List.of(new StageSlot(1, AgentRoleKey.RESEARCHER, "Organize key facts and source citations")),
                            false, false),
                    new ExecutionStage(1, "Grounded Perspectives", 1, true,
                            List.of(
                                    new StageSlot(2, AgentRoleKey.ANALYST, "Logical analysis anchored to evidence"),
                                    new StageSlot(3, AgentRoleKey.DEVELOPER, "Concrete technical implications"),
                                    new StageSlot(4, AgentRoleKey.STRATEGIST, "Strategic options and trade-offs"),
                                    new StageSlot(5, AgentRoleKey.CRITICAL_REVIEWER, "Critique assumptions and source gaps")
                            ),
                            true, false),
                    new ExecutionStage(2, "Fact Verification", 1, false,
                            List.of(new StageSlot(6, AgentRoleKey.FACT_CHECKER, "Audit factual claims against sources")),
                            true, false),
                    new ExecutionStage(3, "Synthesis Draft", 1, false,
                            List.of(new StageSlot(7, AgentRoleKey.SYNTHESIZER, "Unify cited findings and disagreements")),
                            true, false),
                    new ExecutionStage(4, "Final Verdict", 1, false,
                            List.of(new StageSlot(8, AgentRoleKey.FINAL_JUDGE, "Deliver authoritative cited verdict")),
                            true, true)
            );
            default -> unsupportedCount("RESEARCH_ASSISTED", agentCount);
        };
    }

    private List<ExecutionStage> unsupportedCount(String strategyName, int agentCount) {
        throw new ApiException(HttpStatus.BAD_REQUEST,
                "Unsupported agentCount " + agentCount + " for " + strategyName + " (supported: 2, 4, 6, 8).");
    }
}
