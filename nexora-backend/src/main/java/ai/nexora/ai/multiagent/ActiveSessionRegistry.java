package ai.nexora.ai.multiagent;

import ai.nexora.ai.provider.AIProvider.CancellationToken;
import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Tracks active multi-agent sessions in memory for owner-verified cooperative cancellation.
 * A user can ONLY cancel sessions whose owning userId matches their authenticated principal.
 * Note: For multi-replica horizontal scaling, back this signal with Redis pub/sub in a later phase.
 */
@Component
public class ActiveSessionRegistry {

    public record ActiveHandle(String sessionId, String userId, CancellationToken token, Instant startedAt) {}

    private final Map<String, ActiveHandle> active = new ConcurrentHashMap<>();

    public void register(String sessionId, String userId, CancellationToken token) {
        if (sessionId == null || sessionId.isBlank() || userId == null || userId.isBlank() || token == null) {
            throw new IllegalArgumentException("sessionId, userId, and token are required.");
        }
        active.put(sessionId, new ActiveHandle(sessionId, userId, token, Instant.now()));
    }

    public void unregister(String sessionId) {
        if (sessionId != null) {
            active.remove(sessionId);
        }
    }

    /**
     * Cancels an active session ONLY if `requestingUserId` owns it.
     * Returns true when a matching active session was cancelled; false if missing or owned by another user.
     */
    public boolean cancel(String requestingUserId, String sessionId) {
        if (requestingUserId == null || requestingUserId.isBlank() || sessionId == null || sessionId.isBlank()) {
            return false;
        }
        ActiveHandle handle = active.get(sessionId);
        if (handle == null || !handle.userId().equals(requestingUserId)) {
            return false;
        }
        handle.token().cancel();
        return true;
    }

    public boolean isActive(String sessionId) {
        return sessionId != null && active.containsKey(sessionId);
    }

    public int activeCount() {
        return active.size();
    }

    @PreDestroy
    public void cancelAllOnShutdown() {
        for (ActiveHandle handle : active.values()) {
            try {
                handle.token().cancel();
            } catch (Exception ignored) {
                // Best-effort abort during graceful shutdown
            }
        }
        active.clear();
    }
}
