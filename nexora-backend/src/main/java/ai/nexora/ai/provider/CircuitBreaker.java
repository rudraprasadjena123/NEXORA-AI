package ai.nexora.ai.provider;

import ai.nexora.ai.provider.AIProvider.CircuitState;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Thread-safe per-provider circuit breaker preventing retry storms and cascading failures.
 * Transitions: CLOSED -> OPEN (after N consecutive failures) -> HALF_OPEN (after cooldown,
 * permitting a single probe request) -> CLOSED (on success) or OPEN (on failure).
 */
public class CircuitBreaker {

    private final int failureThreshold;
    private final Duration openDuration;
    private final Clock clock;

    private CircuitState state = CircuitState.CLOSED;
    private int consecutiveFailures = 0;
    private Instant openedAt = null;
    private final AtomicBoolean halfOpenProbeInFlight = new AtomicBoolean(false);

    public CircuitBreaker(int failureThreshold, Duration openDuration) {
        this(failureThreshold, openDuration, Clock.systemUTC());
    }

    public CircuitBreaker(int failureThreshold, Duration openDuration, Clock clock) {
        this.failureThreshold = Math.max(1, failureThreshold);
        this.openDuration = openDuration.isNegative() || openDuration.isZero()
                ? Duration.ofSeconds(1)
                : openDuration;
        this.clock = clock;
    }

    public synchronized boolean allowRequest() {
        if (state == CircuitState.CLOSED) {
            return true;
        }
        Instant now = clock.instant();
        if (state == CircuitState.OPEN) {
            if (openedAt != null && !now.isBefore(openedAt.plus(openDuration))) {
                state = CircuitState.HALF_OPEN;
                halfOpenProbeInFlight.set(true);
                return true;
            }
            return false;
        }
        // HALF_OPEN: allow only one probe request at a time
        return halfOpenProbeInFlight.compareAndSet(false, true);
    }

    public synchronized void recordSuccess() {
        state = CircuitState.CLOSED;
        consecutiveFailures = 0;
        openedAt = null;
        halfOpenProbeInFlight.set(false);
    }

    public synchronized void recordFailure() {
        if (state == CircuitState.HALF_OPEN) {
            tripOpen();
            return;
        }
        consecutiveFailures++;
        if (consecutiveFailures >= failureThreshold) {
            tripOpen();
        }
    }

    public synchronized CircuitState getState() {
        if (state == CircuitState.OPEN && openedAt != null
                && !clock.instant().isBefore(openedAt.plus(openDuration))) {
            return CircuitState.HALF_OPEN;
        }
        return state;
    }

    public synchronized int getConsecutiveFailures() {
        return consecutiveFailures;
    }

    public synchronized long getRemainingCooldownSeconds() {
        if (state != CircuitState.OPEN || openedAt == null) {
            return 0L;
        }
        Duration rem = Duration.between(clock.instant(), openedAt.plus(openDuration));
        return Math.max(0L, rem.toSeconds());
    }

    private void tripOpen() {
        state = CircuitState.OPEN;
        openedAt = clock.instant();
        halfOpenProbeInFlight.set(false);
    }
}
