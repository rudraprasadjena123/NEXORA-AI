package ai.nexora.ai.multiagent;

import ai.nexora.entity.MultiAgentSession;

import java.math.BigDecimal;
import java.math.RoundingMode;

/**
 * Explicit cost representation for multi-agent plans and executions.
 * Model prices are not seeded in NEXORA AI by default, so missing prices MUST be
 * represented as UNKNOWN / "unknown", never $0.
 */
public record CostEstimate(
        MultiAgentSession.CostStatus status,
        BigDecimal minUsd,
        BigDecimal maxUsd,
        String display
) {
    public static final String UNKNOWN_DISPLAY = "unknown";

    public static CostEstimate unknown() {
        return new CostEstimate(MultiAgentSession.CostStatus.UNKNOWN, null, null, UNKNOWN_DISPLAY);
    }

    public static CostEstimate estimated(BigDecimal minUsd, BigDecimal maxUsd) {
        if (minUsd == null || maxUsd == null) {
            return unknown();
        }
        BigDecimal min = minUsd.setScale(6, RoundingMode.HALF_UP);
        BigDecimal max = maxUsd.setScale(6, RoundingMode.HALF_UP);
        if (min.compareTo(max) > 0) {
            BigDecimal tmp = min;
            min = max;
            max = tmp;
        }
        String label = min.compareTo(max) == 0
                ? "$" + min.toPlainString()
                : "$" + min.toPlainString() + "–$" + max.toPlainString();
        return new CostEstimate(MultiAgentSession.CostStatus.ESTIMATED, min, max, label);
    }

    public static CostEstimate actual(BigDecimal usd) {
        if (usd == null) {
            return unknown();
        }
        BigDecimal scaled = usd.setScale(6, RoundingMode.HALF_UP);
        return new CostEstimate(MultiAgentSession.CostStatus.ACTUAL, scaled, scaled, "$" + scaled.toPlainString());
    }

    public boolean isKnown() {
        return status != MultiAgentSession.CostStatus.UNKNOWN && maxUsd != null;
    }

    public BigDecimal authoritativeAmount() {
        return isKnown() ? maxUsd : null;
    }
}
