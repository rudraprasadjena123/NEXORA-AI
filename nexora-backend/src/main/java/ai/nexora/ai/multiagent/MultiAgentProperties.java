package ai.nexora.ai.multiagent;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.Set;

/**
 * Hard server-side limits for multi-agent execution (calls, tokens, rounds, time).
 * Values are clamped so misconfiguration cannot remove safety ceilings.
 */
@Component
@ConfigurationProperties(prefix = "nexora.multi-agent")
public class MultiAgentProperties {

    public static final int ABSOLUTE_MAX_CALLS = 12;
    public static final int ABSOLUTE_MAX_ROUNDS = 3;
    public static final int ABSOLUTE_MAX_SESSION_TOKENS = 64_000;
    public static final int ABSOLUTE_MAX_OUTPUT_TOKENS_PER_AGENT = 4_096;
    public static final long ABSOLUTE_MAX_SESSION_DURATION_MS = 300_000L;

    private int maxTotalCalls = 12;
    private int maxRounds = 2;
    private int maxSessionTokens = 24_000;
    private int maxOutputTokensPerAgent = 2_048;
    private int maxPromptChars = 16_000;
    private int maxContextCharsPerStage = 24_000;
    private long maxSessionDurationMs = 120_000L;
    private long maxStageDurationMs = 60_000L;
    private int perCallTimeoutSeconds = 45;
    private int maxFallbacksPerSlot = 1;
    private int minPrimarySuccessForPartial = 1;
    private long defaultMonthlyTokenBudget = 500_000L;
    private Set<Integer> supportedAgentCounts = Set.of(2, 4, 6, 8);

    public static MultiAgentProperties defaults() {
        return new MultiAgentProperties();
    }

    public int getMaxTotalCalls() {
        return Math.min(ABSOLUTE_MAX_CALLS, Math.max(1, maxTotalCalls));
    }

    public void setMaxTotalCalls(int maxTotalCalls) {
        this.maxTotalCalls = maxTotalCalls;
    }

    public int getMaxRounds() {
        return Math.min(ABSOLUTE_MAX_ROUNDS, Math.max(1, maxRounds));
    }

    public void setMaxRounds(int maxRounds) {
        this.maxRounds = maxRounds;
    }

    public int getMaxSessionTokens() {
        return Math.min(ABSOLUTE_MAX_SESSION_TOKENS, Math.max(512, maxSessionTokens));
    }

    public void setMaxSessionTokens(int maxSessionTokens) {
        this.maxSessionTokens = maxSessionTokens;
    }

    public int getMaxOutputTokensPerAgent() {
        return Math.min(ABSOLUTE_MAX_OUTPUT_TOKENS_PER_AGENT, Math.max(128, maxOutputTokensPerAgent));
    }

    public void setMaxOutputTokensPerAgent(int maxOutputTokensPerAgent) {
        this.maxOutputTokensPerAgent = maxOutputTokensPerAgent;
    }

    public int getMaxPromptChars() {
        return Math.max(100, Math.min(64_000, maxPromptChars));
    }

    public void setMaxPromptChars(int maxPromptChars) {
        this.maxPromptChars = maxPromptChars;
    }

    public int getMaxContextCharsPerStage() {
        return Math.max(500, Math.min(100_000, maxContextCharsPerStage));
    }

    public void setMaxContextCharsPerStage(int maxContextCharsPerStage) {
        this.maxContextCharsPerStage = maxContextCharsPerStage;
    }

    public long getMaxSessionDurationMs() {
        return Math.min(ABSOLUTE_MAX_SESSION_DURATION_MS, Math.max(500L, maxSessionDurationMs));
    }

    public void setMaxSessionDurationMs(long maxSessionDurationMs) {
        this.maxSessionDurationMs = maxSessionDurationMs;
    }

    public long getMaxStageDurationMs() {
        return Math.min(getMaxSessionDurationMs(), Math.max(250L, maxStageDurationMs));
    }

    public void setMaxStageDurationMs(long maxStageDurationMs) {
        this.maxStageDurationMs = maxStageDurationMs;
    }

    public int getPerCallTimeoutSeconds() {
        return Math.min(120, Math.max(1, perCallTimeoutSeconds));
    }

    public void setPerCallTimeoutSeconds(int perCallTimeoutSeconds) {
        this.perCallTimeoutSeconds = perCallTimeoutSeconds;
    }

    public int getMaxFallbacksPerSlot() {
        return Math.min(2, Math.max(0, maxFallbacksPerSlot));
    }

    public void setMaxFallbacksPerSlot(int maxFallbacksPerSlot) {
        this.maxFallbacksPerSlot = maxFallbacksPerSlot;
    }

    public int getMinPrimarySuccessForPartial() {
        return Math.max(1, minPrimarySuccessForPartial);
    }

    public void setMinPrimarySuccessForPartial(int minPrimarySuccessForPartial) {
        this.minPrimarySuccessForPartial = minPrimarySuccessForPartial;
    }

    public long getDefaultMonthlyTokenBudget() {
        return Math.max(1_000L, defaultMonthlyTokenBudget);
    }

    public void setDefaultMonthlyTokenBudget(long defaultMonthlyTokenBudget) {
        this.defaultMonthlyTokenBudget = defaultMonthlyTokenBudget;
    }

    public Set<Integer> getSupportedAgentCounts() {
        return supportedAgentCounts == null || supportedAgentCounts.isEmpty()
                ? Set.of(2, 4, 6, 8)
                : Set.copyOf(supportedAgentCounts);
    }

    public void setSupportedAgentCounts(Set<Integer> supportedAgentCounts) {
        this.supportedAgentCounts = supportedAgentCounts;
    }
}
