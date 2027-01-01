package ai.nexora.ai.multiagent;

import ai.nexora.ai.provider.AIProvider.CancellationToken;

import java.time.Clock;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Thread-safe atomic budget guard enforcing hard limits on:
 * - Model calls (never lets parallel threads exceed maxCalls)
 * - Rounds (never exceeds maxRounds)
 * - Session tokens (input + output)
 * - Wall-clock deadline (maxSessionDurationMs)
 * - Cooperative cancellation
 */
public final class ExecutionBudgetGuard {

    public enum Decision {
        ALLOWED,
        CANCELLED,
        DEADLINE_EXCEEDED,
        CALL_LIMIT_EXCEEDED,
        ROUND_LIMIT_EXCEEDED,
        TOKEN_BUDGET_EXCEEDED
    }

    private final int maxCalls;
    private final int maxRounds;
    private final int maxSessionTokens;
    private final Instant deadline;
    private final CancellationToken cancellationToken;
    private final Clock clock;

    private final AtomicInteger callsReserved = new AtomicInteger(0);
    private final AtomicInteger inputTokens = new AtomicInteger(0);
    private final AtomicInteger outputTokens = new AtomicInteger(0);
    private final AtomicInteger highestRound = new AtomicInteger(0);

    public ExecutionBudgetGuard(
            int maxCalls,
            int maxRounds,
            int maxSessionTokens,
            long maxDurationMs,
            CancellationToken cancellationToken) {
        this(maxCalls, maxRounds, maxSessionTokens, maxDurationMs, cancellationToken, Clock.systemUTC());
    }

    public ExecutionBudgetGuard(
            int maxCalls,
            int maxRounds,
            int maxSessionTokens,
            long maxDurationMs,
            CancellationToken cancellationToken,
            Clock clock) {
        this.maxCalls = Math.max(1, maxCalls);
        this.maxRounds = Math.max(1, maxRounds);
        this.maxSessionTokens = Math.max(1, maxSessionTokens);
        this.clock = clock == null ? Clock.systemUTC() : clock;
        this.deadline = this.clock.instant().plusMillis(Math.max(100L, maxDurationMs));
        this.cancellationToken = cancellationToken == null ? CancellationToken.none() : cancellationToken;
    }

    /**
     * Checks all guards without reserving a call slot.
     */
    public Decision checkBeforeStage(int roundNumber) {
        if (cancellationToken.isCancelled()) {
            return Decision.CANCELLED;
        }
        if (!clock.instant().isBefore(deadline)) {
            return Decision.DEADLINE_EXCEEDED;
        }
        if (roundNumber > maxRounds) {
            return Decision.ROUND_LIMIT_EXCEEDED;
        }
        if (totalTokensUsed() >= maxSessionTokens) {
            return Decision.TOKEN_BUDGET_EXCEEDED;
        }
        highestRound.accumulateAndGet(Math.max(0, roundNumber), Math::max);
        return Decision.ALLOWED;
    }

    /**
     * Atomically checks limits and reserves exactly 1 model-call slot.
     * Guarantees parallel virtual threads can NEVER overshoot maxCalls.
     */
    public Decision tryReserveCall(int roundNumber) {
        Decision stageDecision = checkBeforeStage(roundNumber);
        if (stageDecision != Decision.ALLOWED) {
            return stageDecision;
        }
        while (true) {
            int current = callsReserved.get();
            if (current >= maxCalls) {
                return Decision.CALL_LIMIT_EXCEEDED;
            }
            if (callsReserved.compareAndSet(current, current + 1)) {
                return Decision.ALLOWED;
            }
        }
    }

    /**
     * Computes remaining wall-clock seconds clamped to at least 1s (0 if expired).
     */
    public long remainingMillis() {
        long ms = deadline.toEpochMilli() - clock.instant().toEpochMilli();
        return Math.max(0L, ms);
    }

    public int boundedTimeoutSeconds(int preferredSeconds) {
        long remainingMs = remainingMillis();
        if (remainingMs <= 0L) {
            return 0;
        }
        long remainingSec = Math.max(1L, (remainingMs + 999L) / 1000L);
        return (int) Math.min(Math.max(1, preferredSeconds), remainingSec);
    }

    public void recordTokens(Integer inTokens, Integer outTokens) {
        if (inTokens != null && inTokens > 0) {
            inputTokens.addAndGet(inTokens);
        }
        if (outTokens != null && outTokens > 0) {
            outputTokens.addAndGet(outTokens);
        }
    }

    public int remainingTokens() {
        return Math.max(0, maxSessionTokens - totalTokensUsed());
    }

    public int getCallsExecuted() {
        return callsReserved.get();
    }

    public int getInputTokens() {
        return inputTokens.get();
    }

    public int getOutputTokens() {
        return outputTokens.get();
    }

    public int totalTokensUsed() {
        return inputTokens.get() + outputTokens.get();
    }

    public int getHighestRound() {
        return highestRound.get();
    }

    public int getMaxCalls() {
        return maxCalls;
    }

    public int getMaxRounds() {
        return maxRounds;
    }

    public int getMaxSessionTokens() {
        return maxSessionTokens;
    }

    public Instant getDeadline() {
        return deadline;
    }

    public boolean isCancelled() {
        return cancellationToken.isCancelled();
    }

    public boolean isDeadlineExceeded() {
        return !clock.instant().isBefore(deadline);
    }
}
