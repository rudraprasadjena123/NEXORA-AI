package ai.nexora.ai.provider;

import ai.nexora.ai.provider.AIProvider.CircuitState;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;

import static org.junit.jupiter.api.Assertions.*;

class CircuitBreakerTest {

    static final class MutableClock extends Clock {
        private Instant current;
        MutableClock(Instant initial) { this.current = initial; }
        void advance(Duration d) { this.current = this.current.plus(d); }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return current; }
    }

    @Test
    void transitionsClosedToOpenToHalfOpenToClosed() {
        MutableClock clock = new MutableClock(Instant.parse("2026-12-31T00:00:00Z"));
        CircuitBreaker cb = new CircuitBreaker(2, Duration.ofSeconds(30), clock);

        assertEquals(CircuitState.CLOSED, cb.getState());
        assertTrue(cb.allowRequest());

        cb.recordFailure();
        assertEquals(CircuitState.CLOSED, cb.getState());

        cb.recordFailure();
        assertEquals(CircuitState.OPEN, cb.getState());
        assertFalse(cb.allowRequest());

        clock.advance(Duration.ofSeconds(31));
        assertEquals(CircuitState.HALF_OPEN, cb.getState());
        assertTrue(cb.allowRequest(), "One probe request must be allowed in HALF_OPEN.");
        assertFalse(cb.allowRequest(), "Concurrent second probe must be blocked in HALF_OPEN.");

        cb.recordSuccess();
        assertEquals(CircuitState.CLOSED, cb.getState());
        assertTrue(cb.allowRequest());
    }

    @Test
    void reopensWhenHalfOpenProbeFails() {
        MutableClock clock = new MutableClock(Instant.parse("2026-12-31T00:00:00Z"));
        CircuitBreaker cb = new CircuitBreaker(1, Duration.ofSeconds(15), clock);

        cb.recordFailure();
        assertEquals(CircuitState.OPEN, cb.getState());

        clock.advance(Duration.ofSeconds(16));
        assertTrue(cb.allowRequest());
        cb.recordFailure();

        assertEquals(CircuitState.OPEN, cb.getState());
        assertFalse(cb.allowRequest());
    }
}
