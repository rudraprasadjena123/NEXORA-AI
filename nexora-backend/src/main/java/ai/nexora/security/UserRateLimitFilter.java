package ai.nexora.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.net.URI;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Per-user (or per-IP for unauthenticated health/provider probes) sliding-window burst rate limiter.
 * Note: Daily persistent user quotas are strictly enforced in MySQL via QuotaService.
 */
@Component
public class UserRateLimitFilter extends OncePerRequestFilter {

    private static final long WINDOW_MS = 60_000L;
    private static final int MAX_BUCKETS = 10_000;

    private final int maxRequestsPerMinute;
    private final ObjectMapper objectMapper;
    private final ConcurrentHashMap<String, Deque<Long>> buckets = new ConcurrentHashMap<>();

    public UserRateLimitFilter(
            @Value("${nexora.security.rate-limit-per-minute:30}") int maxRequestsPerMinute,
            ObjectMapper objectMapper) {
        this.maxRequestsPerMinute = Math.max(5, maxRequestsPerMinute);
        this.objectMapper = objectMapper;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return path.startsWith("/actuator/") || !path.startsWith("/api/v1/");
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {

        String key = resolveBucketKey(request);
        long now = System.currentTimeMillis();
        if (buckets.size() > MAX_BUCKETS) {
            evictExpiredBuckets(now - WINDOW_MS);
            if (buckets.size() > MAX_BUCKETS) {
                var it = buckets.keySet().iterator();
                while (buckets.size() > MAX_BUCKETS && it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
        }
        Deque<Long> timestamps = buckets.computeIfAbsent(key, ignored -> new ArrayDeque<>());
        boolean allowed;
        long retryAfterSeconds = 60;
        synchronized (timestamps) {
            long cutoff = now - WINDOW_MS;
            while (!timestamps.isEmpty() && timestamps.peekFirst() <= cutoff) {
                timestamps.pollFirst();
            }
            if (timestamps.size() >= maxRequestsPerMinute) {
                allowed = false;
                long oldest = timestamps.peekFirst() == null ? now : timestamps.peekFirst();
                retryAfterSeconds = Math.max(1L, ((oldest + WINDOW_MS) - now + 999L) / 1000L);
            } else {
                timestamps.addLast(now);
                allowed = true;
            }
        }

        if (!allowed) {
            response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
            response.setHeader("Retry-After", String.valueOf(retryAfterSeconds));
            response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
            ProblemDetail pd = ProblemDetail.forStatusAndDetail(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "Too many requests. Please wait before retrying."
            );
            pd.setTitle("Rate Limit Exceeded");
            pd.setInstance(URI.create(request.getRequestURI()));
            objectMapper.writeValue(response.getOutputStream(), pd);
            return;
        }
        filterChain.doFilter(request, response);
    }

    private void evictExpiredBuckets(long cutoff) {
        buckets.entrySet().removeIf(entry -> {
            Deque<Long> q = entry.getValue();
            synchronized (q) {
                while (!q.isEmpty() && q.peekFirst() <= cutoff) {
                    q.pollFirst();
                }
                return q.isEmpty();
            }
        });
    }

    private String resolveBucketKey(HttpServletRequest request) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof AuthenticatedUser user) {
            return "uid:" + user.userId();
        }
        String ip = request.getRemoteAddr();
        return "ip:" + (ip == null ? "unknown" : ip);
    }
}
