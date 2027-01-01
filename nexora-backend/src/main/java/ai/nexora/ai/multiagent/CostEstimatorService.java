package ai.nexora.ai.multiagent;

import ai.nexora.entity.AiModelEntity;
import ai.nexora.repository.AiModelRepository;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.List;
import java.util.Optional;

/**
 * Calculates estimated and actual USD costs strictly from seeded `ai_models` rates.
 * Because model prices are not seeded by default, any missing or null rate produces
 * {@link CostEstimate#unknown()} ("unknown"), never $0.
 */
@Service
public class CostEstimatorService {

    private static final BigDecimal ONE_MILLION = new BigDecimal("1000000");

    private final AiModelRepository modelRepository;

    public CostEstimatorService(AiModelRepository modelRepository) {
        this.modelRepository = modelRepository;
    }

    /**
     * Estimates cost for a single call given expected input and max output tokens.
     * Returns UNKNOWN if the model is not found or either rate is null.
     */
    public CostEstimate estimateCall(String modelCode, int estimatedInputTokens, int maxOutputTokens) {
        Optional<AiModelEntity> modelOpt = findModel(modelCode);
        if (modelOpt.isEmpty()) {
            return CostEstimate.unknown();
        }
        AiModelEntity model = modelOpt.get();
        if (model.getInputCostPer1m() == null || model.getOutputCostPer1m() == null) {
            return CostEstimate.unknown();
        }
        BigDecimal inputCost = tokenCost(model.getInputCostPer1m(), Math.max(0, estimatedInputTokens));
        BigDecimal minOutputCost = BigDecimal.ZERO;
        BigDecimal maxOutputCost = tokenCost(model.getOutputCostPer1m(), Math.max(0, maxOutputTokens));
        return CostEstimate.estimated(inputCost.add(minOutputCost), inputCost.add(maxOutputCost));
    }

    /**
     * Computes actual cost for a completed call using provider-reported token counts.
     * Returns UNKNOWN if the model has no seeded rates OR if token counts are unavailable.
     */
    public CostEstimate calculateActualCall(String modelCode, Integer inputTokens, Integer outputTokens) {
        if (inputTokens == null || outputTokens == null) {
            return CostEstimate.unknown();
        }
        Optional<AiModelEntity> modelOpt = findModel(modelCode);
        if (modelOpt.isEmpty()) {
            return CostEstimate.unknown();
        }
        AiModelEntity model = modelOpt.get();
        if (model.getInputCostPer1m() == null || model.getOutputCostPer1m() == null) {
            return CostEstimate.unknown();
        }
        BigDecimal inputCost = tokenCost(model.getInputCostPer1m(), Math.max(0, inputTokens));
        BigDecimal outputCost = tokenCost(model.getOutputCostPer1m(), Math.max(0, outputTokens));
        return CostEstimate.actual(inputCost.add(outputCost));
    }

    /**
     * Aggregates a list of call estimates into one session estimate.
     * If ANY call has UNKNOWN cost, the aggregate is strictly UNKNOWN — never a misleading partial or $0 total.
     */
    public CostEstimate aggregateEstimated(List<CostEstimate> estimates) {
        if (estimates == null || estimates.isEmpty()) {
            return CostEstimate.unknown();
        }
        BigDecimal minSum = BigDecimal.ZERO;
        BigDecimal maxSum = BigDecimal.ZERO;
        for (CostEstimate est : estimates) {
            if (est == null || !est.isKnown() || est.minUsd() == null || est.maxUsd() == null) {
                return CostEstimate.unknown();
            }
            minSum = minSum.add(est.minUsd());
            maxSum = maxSum.add(est.maxUsd());
        }
        return CostEstimate.estimated(minSum, maxSum);
    }

    /**
     * Aggregates actual costs across executed calls.
     * If ANY executed call has UNKNOWN cost, the session total is strictly UNKNOWN — never $0.
     */
    public CostEstimate aggregateActual(List<CostEstimate> actuals) {
        if (actuals == null || actuals.isEmpty()) {
            return CostEstimate.unknown();
        }
        BigDecimal total = BigDecimal.ZERO;
        for (CostEstimate est : actuals) {
            if (est == null || !est.isKnown() || est.maxUsd() == null) {
                return CostEstimate.unknown();
            }
            total = total.add(est.maxUsd());
        }
        return CostEstimate.actual(total);
    }

    private Optional<AiModelEntity> findModel(String modelCode) {
        if (modelCode == null || modelCode.isBlank()) {
            return Optional.empty();
        }
        return modelRepository.findByModelCode(modelCode);
    }

    private BigDecimal tokenCost(BigDecimal ratePer1m, int tokens) {
        return ratePer1m
                .multiply(BigDecimal.valueOf(tokens))
                .divide(ONE_MILLION, 6, RoundingMode.HALF_UP);
    }
}
