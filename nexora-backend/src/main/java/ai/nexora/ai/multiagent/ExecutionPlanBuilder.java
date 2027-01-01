package ai.nexora.ai.multiagent;

import ai.nexora.ai.multiagent.ExecutionPlan.MultiAgentRequest;
import ai.nexora.ai.multiagent.ExecutionPlan.Plan;
import ai.nexora.ai.multiagent.ExecutionPlan.PlannedSlot;
import ai.nexora.ai.multiagent.ExecutionPlan.PlannedStage;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.ai.router.ModelRouter.RoutingCriteria;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

import java.util.*;

/**
 * Pure, zero-LLM-call execution planner.
 * Validates strategy, agent count, prompt bounds, and hard limits on calls/tokens/rounds/time.
 * Assigns healthy models via ModelRouter (preferring distinct families/providers per agent slot)
 * and calculates cost strictly from seeded rates (returning "unknown" when unseeded).
 */
@Component
public class ExecutionPlanBuilder {

    private final StrategyBlueprint strategyBlueprint;
    private final AgentRoleRegistry roleRegistry;
    private final ModelRouter modelRouter;
    private final CostEstimatorService costEstimator;
    private final MultiAgentProperties properties;

    public ExecutionPlanBuilder(
            StrategyBlueprint strategyBlueprint,
            AgentRoleRegistry roleRegistry,
            ModelRouter modelRouter,
            CostEstimatorService costEstimator,
            MultiAgentProperties properties) {
        this.strategyBlueprint = strategyBlueprint;
        this.roleRegistry = roleRegistry;
        this.modelRouter = modelRouter;
        this.costEstimator = costEstimator;
        this.properties = properties;
    }

    public Plan build(MultiAgentRequest request) {
        if (request == null || request.prompt() == null || request.prompt().isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Prompt is required.");
        }
        String trimmedPrompt = request.prompt().trim();
        if (trimmedPrompt.length() > properties.getMaxPromptChars()) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Prompt exceeds maximum allowed length (" + properties.getMaxPromptChars() + " characters).");
        }
        if (request.strategy() == null) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Execution strategy is required.");
        }
        if (!request.strategy().isImplemented()) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Strategy " + request.strategy().name() + " is not yet enabled in Phase 5.2.");
        }
        if (!properties.getSupportedAgentCounts().contains(request.agentCount())) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Unsupported agentCount " + request.agentCount()
                            + ". Supported values: " + properties.getSupportedAgentCounts().stream().sorted().toList());
        }

        List<ExecutionStage> blueprintStages = strategyBlueprint.buildStages(request.strategy(), request.agentCount());

        int maxRoundInBlueprint = blueprintStages.stream().mapToInt(ExecutionStage::roundNumber).max().orElse(1);
        int hardMaxRounds = properties.getMaxRounds();
        if (maxRoundInBlueprint > hardMaxRounds) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Plan requires " + maxRoundInBlueprint + " rounds, exceeding configured hard limit of " + hardMaxRounds + ".");
        }

        int plannedCalls = blueprintStages.stream().mapToInt(s -> s.slots().size()).sum();
        int effectiveMaxCallsCap = properties.getMaxTotalCalls();
        if (request.requestedMaxCalls() != null) {
            if (request.requestedMaxCalls() < 1) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "requestedMaxCalls must be at least 1.");
            }
            effectiveMaxCallsCap = Math.min(effectiveMaxCallsCap, request.requestedMaxCalls());
        }
        if (plannedCalls > effectiveMaxCallsCap) {
            throw new ApiException(HttpStatus.BAD_REQUEST,
                    "Plan requires " + plannedCalls + " model calls, exceeding hard call limit of " + effectiveMaxCallsCap + ".");
        }

        // Allow fallback reserve strictly bounded by maxTotalCalls
        int fallbackHeadroom = Math.min(
                effectiveMaxCallsCap - plannedCalls,
                Math.min(properties.getMaxFallbacksPerSlot() * request.agentCount(), plannedCalls));
        int maxCalls = plannedCalls + Math.max(0, fallbackHeadroom);

        int tokenBudget = properties.getMaxSessionTokens();
        if (request.requestedMaxTokenBudget() != null) {
            if (request.requestedMaxTokenBudget() < 256) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "requestedMaxTokenBudget must be at least 256.");
            }
            tokenBudget = Math.min(tokenBudget, request.requestedMaxTokenBudget());
        }

        long maxSessionDurationMs = properties.getMaxSessionDurationMs();
        if (request.requestedMaxDurationMs() != null) {
            if (request.requestedMaxDurationMs() < 500L) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "requestedMaxDurationMs must be at least 500ms.");
            }
            maxSessionDurationMs = Math.min(maxSessionDurationMs, request.requestedMaxDurationMs());
        }
        long maxStageDurationMs = Math.min(properties.getMaxStageDurationMs(), maxSessionDurationMs);

        // Assign distinct healthy models to distinct logical agent slots where available
        List<Integer> distinctSlots = blueprintStages.stream()
                .flatMap(s -> s.slots().stream())
                .map(ExecutionStage.StageSlot::agentSlot)
                .distinct()
                .sorted()
                .toList();

        List<String> requestedModels = request.userSelectedModelIds() == null ? List.of() : request.userSelectedModelIds();
        List<String> pool = modelRouter.selectModels(new RoutingCriteria(
                "reasoning", false, 0, distinctSlots.size(), requestedModels, request.preferLowCost()));

        if (pool.isEmpty()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,
                    "No healthy configured AI models are currently available for multi-agent execution.");
        }

        Map<Integer, String> modelBySlot = new HashMap<>();
        int modelReuseCount = 0;
        Set<String> assignedModels = new HashSet<>();
        for (int i = 0; i < distinctSlots.size(); i++) {
            String modelCode = pool.get(i % pool.size());
            modelBySlot.put(distinctSlots.get(i), modelCode);
            if (!assignedModels.add(modelCode)) {
                modelReuseCount++;
            }
        }

        // Build immutable planned stages and compute cost estimate (strictly UNKNOWN if any rate missing)
        List<String> warnings = new ArrayList<>();
        if (modelReuseCount > 0) {
            warnings.add("Only " + pool.size() + " distinct healthy model(s) available; "
                    + modelReuseCount + " agent slot(s) reuse a model with a different role prompt.");
        }

        int approxPromptTokens = estimateTokens(trimmedPrompt);
        int perSlotCap = Math.max(128, Math.min(properties.getMaxOutputTokensPerAgent(), tokenBudget / Math.max(1, plannedCalls)));
        List<CostEstimate> callEstimates = new ArrayList<>(plannedCalls);
        List<PlannedStage> plannedStages = new ArrayList<>(blueprintStages.size());

        for (ExecutionStage stage : blueprintStages) {
            List<PlannedSlot> plannedSlots = new ArrayList<>(stage.slots().size());
            Set<String> seenInStage = new HashSet<>();
            for (ExecutionStage.StageSlot slot : stage.slots()) {
                AgentRoleSpec role = roleRegistry.get(slot.roleKey());
                String modelCode = modelBySlot.get(slot.agentSlot());
                String providerKey = modelRouter.findProviderForModel(modelCode)
                        .map(AIProvider::providerKey)
                        .orElse("unknown");
                int roleOutputCap = Math.max(128, Math.min(
                        properties.getMaxOutputTokensPerAgent(),
                        Math.max(perSlotCap, (int) Math.round(tokenBudget * role.tokenShare()))));
                // Ensure total planned output ceiling cannot violate session token budget dramatically
                roleOutputCap = Math.min(roleOutputCap, Math.max(128, tokenBudget / Math.max(1, plannedCalls)));
                boolean reusedInStage = !seenInStage.add(modelCode);
                boolean reusedOverall = reusedInStage || (pool.size() < distinctSlots.size());

                plannedSlots.add(new PlannedSlot(
                        slot.agentSlot(),
                        role.key(),
                        role.displayName(),
                        slot.purpose(),
                        modelCode,
                        providerKey,
                        role.systemPromptVersion(),
                        roleOutputCap,
                        role.defaultTemperature(),
                        reusedOverall));

                int estInputTokens = approxPromptTokens + (stage.requiresPeerOutputs() ? 800 : 120);
                callEstimates.add(costEstimator.estimateCall(modelCode, estInputTokens, roleOutputCap));
            }
            plannedStages.add(new PlannedStage(
                    stage.stageIndex(),
                    stage.stageName(),
                    stage.roundNumber(),
                    stage.parallel(),
                    stage.requiresPeerOutputs(),
                    stage.finalSynthesisStage(),
                    List.copyOf(plannedSlots)));
        }

        CostEstimate totalCostEstimate = costEstimator.aggregateEstimated(callEstimates);
        if (!totalCostEstimate.isKnown()) {
            warnings.add("Model pricing is not seeded; estimated and actual cost will be shown as unknown.");
        }

        // Charge strictly 1 quota unit per model call. Reserve maxCalls upfront and refund unused calls on completion.
        int quotaUnitsReserved = maxCalls;

        return new Plan(
                request.strategy(),
                request.agentCount(),
                List.copyOf(plannedStages),
                plannedCalls,
                maxCalls,
                maxRoundInBlueprint,
                tokenBudget,
                maxSessionDurationMs,
                maxStageDurationMs,
                properties.getPerCallTimeoutSeconds(),
                modelReuseCount,
                quotaUnitsReserved,
                totalCostEstimate,
                List.copyOf(warnings));
    }

    static int estimateTokens(String text) {
        if (text == null || text.isEmpty()) {
            return 0;
        }
        return Math.max(1, (int) Math.ceil(text.length() / 4.0));
    }
}
