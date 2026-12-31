package ai.nexora.ai.provider;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

/**
 * Shared execution engine for all HTTP-based AI providers.
 * Enforces:
 * - Explicit connect, read, and overall timeouts
 * - Per-provider concurrency semaphore (prevents uncontrolled parallel requests)
 * - CircuitBreaker state checks (CLOSED / OPEN / HALF_OPEN)
 * - Exponential backoff with jitter on retryable failures ONLY (never retries auth/400/malformed/cancel)
 * - Respects upstream Retry-After header
 * - Rolling EMA latency tracking
 * - Immediate cancellation of upstream HTTP streams
 */
public abstract class AbstractHttpAIProvider implements AIProvider {

    protected static final ObjectMapper JSON = new ObjectMapper();
    protected static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {};

    private static final ScheduledExecutorService TIMEOUT_SCHEDULER =
            Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "nexora-provider-timeout");
                t.setDaemon(true);
                return t;
            });

    protected final ProviderReliabilityConfig reliability;
    protected final CircuitBreaker circuitBreaker;
    protected final HttpClient httpClient;
    private final Semaphore concurrencyGate;
    private final AtomicReference<Double> latencyEmaMs = new AtomicReference<>(null);

    protected AbstractHttpAIProvider(ProviderReliabilityConfig reliability) {
        this.reliability = reliability == null ? ProviderReliabilityConfig.defaults() : reliability;
        this.circuitBreaker = new CircuitBreaker(
                this.reliability.getCircuitFailureThreshold(),
                Duration.ofSeconds(this.reliability.getCircuitOpenDurationSeconds()));
        this.concurrencyGate = new Semaphore(this.reliability.getMaxConcurrentPerProvider(), true);
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(this.reliability.getConnectTimeoutSeconds()))
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
    }

    public CircuitBreaker getCircuitBreaker() {
        return circuitBreaker;
    }

    public Double getAvgLatencyMs() {
        return latencyEmaMs.get();
    }

    protected void recordLatency(long latencyMs) {
        if (latencyMs <= 0) return;
        latencyEmaMs.updateAndGet(prev -> prev == null ? (double) latencyMs : (prev * 0.7) + (latencyMs * 0.3));
    }

    protected Duration effectiveTimeout(ProviderRequest request) {
        int requested = request.timeoutSeconds() > 0
                ? request.timeoutSeconds()
                : reliability.getOverallTimeoutSeconds();
        int capped = Math.min(requested, reliability.getOverallTimeoutSeconds());
        return Duration.ofSeconds(Math.max(1, capped));
    }

    protected String resolveDisplayName(String modelCode) {
        return listModels().stream()
                .filter(m -> m.modelCode().equals(modelCode))
                .map(ModelMetadata::displayName)
                .findFirst()
                .orElse(modelCode);
    }

    protected ProviderHealth buildHealth(boolean configured, boolean enabled, String healthyDetail, String unconfiguredDetail) {
        if (!configured || !enabled) {
            return new ProviderHealth(providerKey(), "UNCONFIGURED", unconfiguredDetail,
                    circuitBreaker.getState(), getAvgLatencyMs(), configured, enabled);
        }
        CircuitState cs = circuitBreaker.getState();
        if (cs == CircuitState.OPEN) {
            return new ProviderHealth(providerKey(), "UNAVAILABLE",
                    "Circuit breaker open (" + circuitBreaker.getRemainingCooldownSeconds() + "s remaining).",
                    cs, getAvgLatencyMs(), true, true);
        }
        if (cs == CircuitState.HALF_OPEN) {
            return new ProviderHealth(providerKey(), "DEGRADED",
                    "Circuit breaker half-open (awaiting probe).",
                    cs, getAvgLatencyMs(), true, true);
        }
        return new ProviderHealth(providerKey(), "HEALTHY", healthyDetail,
                cs, getAvgLatencyMs(), true, true);
    }

    protected abstract HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception;

    protected abstract ProviderResponse parseGenerateResponse(ProviderRequest request, String body, long latencyMs);

    protected abstract HttpRequest buildStreamRequest(ProviderRequest request) throws Exception;

    protected abstract boolean isNdjsonStream();

    protected abstract boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception;

    @Override
    public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
        return CompletableFuture.supplyAsync(() -> executeGenerate(request));
    }

    private ProviderResponse executeGenerate(ProviderRequest request) {
        if (!isEnabled() || !isConfigured()) {
            return unconfiguredResponse(request.modelCode());
        }
        if (request.effectiveCancellation().isCancelled()) {
            return errorResponse(request.modelCode(), "CANCELLED", ProviderErrorCode.CANCELLED,
                    "Request cancelled.", false, 0L);
        }
        if (!circuitBreaker.allowRequest()) {
            return errorResponse(request.modelCode(), "UNAVAILABLE", ProviderErrorCode.CIRCUIT_OPEN,
                    providerKey() + " circuit breaker is open.", true, 0L);
        }
        if (!concurrencyGate.tryAcquire()) {
            return errorResponse(request.modelCode(), "RATE_LIMITED", ProviderErrorCode.CONCURRENCY_LIMIT,
                    providerKey() + " concurrency limit reached.", true, 0L);
        }

        long overallStart = System.currentTimeMillis();
        int maxAttempts = 1 + reliability.getMaxRetries();
        ProviderResponse lastError = null;

        try {
            for (int attempt = 1; attempt <= maxAttempts; attempt++) {
                if (request.effectiveCancellation().isCancelled()) {
                    return errorResponse(request.modelCode(), "CANCELLED", ProviderErrorCode.CANCELLED,
                            "Request cancelled.", false, System.currentTimeMillis() - overallStart);
                }

                long attemptStart = System.currentTimeMillis();
                try {
                    HttpRequest httpReq = buildGenerateRequest(request);
                    HttpResponse<String> resp = httpClient.send(httpReq, HttpResponse.BodyHandlers.ofString());
                    long latency = System.currentTimeMillis() - attemptStart;

                    if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                        ProviderResponse parsed = parseGenerateResponse(request, resp.body(), latency);
                        if ("SUCCESS".equals(parsed.status())) {
                            circuitBreaker.recordSuccess();
                            recordLatency(latency);
                            return parsed;
                        }
                        // Empty or malformed responses are NOT retried to avoid wasted calls
                        return parsed;
                    }

                    ProviderErrorMapper.MappedError mapped =
                            ProviderErrorMapper.mapHttpStatus(providerKey(), resp.statusCode(), resp.headers());
                    lastError = errorResponse(request.modelCode(), mapped.status(), mapped.code(),
                            mapped.message(), mapped.retryable(), latency);

                    if (!mapped.retryable() || attempt == maxAttempts) {
                        if (shouldTripCircuit(mapped.code())) {
                            circuitBreaker.recordFailure();
                        }
                        return lastError;
                    }
                    sleepBackoff(attempt, mapped.retryAfterMs(), request.effectiveCancellation());
                } catch (Exception ex) {
                    long latency = System.currentTimeMillis() - attemptStart;
                    boolean cancelled = request.effectiveCancellation().isCancelled();
                    ProviderErrorMapper.MappedError mapped = ProviderErrorMapper.mapException(providerKey(), ex, cancelled);
                    lastError = errorResponse(request.modelCode(), mapped.status(), mapped.code(),
                            mapped.message(), mapped.retryable(), latency);

                    if (cancelled || !mapped.retryable() || attempt == maxAttempts) {
                        if (!cancelled && shouldTripCircuit(mapped.code())) {
                            circuitBreaker.recordFailure();
                        }
                        return lastError;
                    }
                    sleepBackoff(attempt, null, request.effectiveCancellation());
                }
            }
            return lastError != null ? lastError
                    : errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.UPSTREAM_ERROR,
                            providerKey() + " request failed.", false, System.currentTimeMillis() - overallStart);
        } finally {
            concurrencyGate.release();
        }
    }

    @Override
    public CompletableFuture<ProviderResponse> stream(ProviderRequest request, Consumer<StreamEvent> listener) {
        return CompletableFuture.supplyAsync(() -> executeStream(request, listener));
    }

    private ProviderResponse executeStream(ProviderRequest request, Consumer<StreamEvent> listener) {
        String modelCode = request.modelCode();
        if (!isEnabled() || !isConfigured()) {
            ProviderResponse resp = unconfiguredResponse(modelCode);
            listener.accept(new StreamEvent.Error(providerKey(), modelCode, resp.errorCode(), resp.errorMessage(), false, ""));
            return resp;
        }
        if (request.effectiveCancellation().isCancelled()) {
            ProviderResponse resp = errorResponse(modelCode, "CANCELLED", ProviderErrorCode.CANCELLED,
                    "Stream cancelled.", false, 0L);
            listener.accept(new StreamEvent.Error(providerKey(), modelCode, resp.errorCode(), resp.errorMessage(), false, ""));
            return resp;
        }
        if (!circuitBreaker.allowRequest()) {
            ProviderResponse resp = errorResponse(modelCode, "UNAVAILABLE", ProviderErrorCode.CIRCUIT_OPEN,
                    providerKey() + " circuit breaker is open.", true, 0L);
            listener.accept(new StreamEvent.Error(providerKey(), modelCode, resp.errorCode(), resp.errorMessage(), true, ""));
            return resp;
        }
        if (!concurrencyGate.tryAcquire()) {
            ProviderResponse resp = errorResponse(modelCode, "RATE_LIMITED", ProviderErrorCode.CONCURRENCY_LIMIT,
                    providerKey() + " concurrency limit reached.", true, 0L);
            listener.accept(new StreamEvent.Error(providerKey(), modelCode, resp.errorCode(), resp.errorMessage(), true, ""));
            return resp;
        }

        long start = System.currentTimeMillis();
        CancellationToken userCancel = request.effectiveCancellation();
        CancellationToken streamCancel = new CancellationToken();
        AtomicBoolean timedOut = new AtomicBoolean(false);
        userCancel.onCancel(streamCancel::cancel);
        ScheduledFuture<?> timeoutTask = TIMEOUT_SCHEDULER.schedule(() -> {
            timedOut.set(true);
            streamCancel.cancel();
        }, effectiveTimeout(request).toMillis(), TimeUnit.MILLISECONDS);

        try {
            HttpRequest httpReq = buildStreamRequest(request);
            HttpResponse<InputStream> httpResp = httpClient.send(httpReq, HttpResponse.BodyHandlers.ofInputStream());

            if (httpResp.statusCode() < 200 || httpResp.statusCode() >= 300) {
                try (InputStream ignored = httpResp.body()) {
                    // Drain/close error stream immediately
                }
                ProviderErrorMapper.MappedError mapped =
                        ProviderErrorMapper.mapHttpStatus(providerKey(), httpResp.statusCode(), httpResp.headers());
                if (shouldTripCircuit(mapped.code())) {
                    circuitBreaker.recordFailure();
                }
                ProviderResponse err = errorResponse(modelCode, mapped.status(), mapped.code(),
                        mapped.message(), mapped.retryable(), System.currentTimeMillis() - start);
                listener.accept(new StreamEvent.Error(providerKey(), modelCode,
                        err.errorCode(), err.errorMessage(), err.retryable(), ""));
                return err;
            }

            listener.accept(new StreamEvent.Start(providerKey(), modelCode, resolveDisplayName(modelCode)));

            SseStreamReader.StreamOutcome outcome = isNdjsonStream()
                    ? SseStreamReader.readNdjson(httpResp.body(), providerKey(), modelCode, start, streamCancel, listener, this::handleStreamChunk)
                    : SseStreamReader.readSse(httpResp.body(), providerKey(), modelCode, start, streamCancel, listener, this::handleStreamChunk);

            long latency = System.currentTimeMillis() - start;
            if (outcome.completed()) {
                circuitBreaker.recordSuccess();
                recordLatency(latency);
                ProviderResponse done = new ProviderResponse(
                        providerKey(), modelCode, "SUCCESS",
                        outcome.accumulatedText(), null, null,
                        latency, outcome.inputTokens(), outcome.outputTokens(),
                        false, outcome.ttftMs(), false, false);
                listener.accept(new StreamEvent.Done(providerKey(), modelCode, done));
                return done;
            }

            boolean partial = !outcome.accumulatedText().isEmpty();
            boolean userCancelled = userCancel.isCancelled();
            boolean isTimeout = (timedOut.get() || outcome.errorCode() == ProviderErrorCode.TIMEOUT) && !userCancelled;

            String status;
            ProviderErrorCode errCode;
            String errMsg;
            boolean retryable;
            if (isTimeout) {
                circuitBreaker.recordFailure();
                status = partial ? "PARTIAL" : "TIMEOUT";
                errCode = ProviderErrorCode.TIMEOUT;
                errMsg = providerKey() + " stream timed out.";
                retryable = !partial;
            } else if (userCancelled || outcome.cancelled()) {
                status = "CANCELLED";
                errCode = ProviderErrorCode.CANCELLED;
                errMsg = outcome.errorMessage() == null ? "Stream cancelled." : outcome.errorMessage();
                retryable = false;
            } else {
                errCode = outcome.errorCode() == null ? ProviderErrorCode.STREAM_INTERRUPTED : outcome.errorCode();
                if (shouldTripCircuit(errCode)) {
                    circuitBreaker.recordFailure();
                }
                status = partial ? "PARTIAL" : "ERROR";
                errMsg = outcome.errorMessage();
                retryable = !partial;
            }

            ProviderResponse err = new ProviderResponse(
                    providerKey(), modelCode, status,
                    partial ? outcome.accumulatedText() : null,
                    errCode.name(),
                    errMsg,
                    latency, outcome.inputTokens(), outcome.outputTokens(),
                    retryable, outcome.ttftMs(), partial, false);
            listener.accept(new StreamEvent.Error(
                    providerKey(), modelCode, err.errorCode(), err.errorMessage(),
                    err.retryable(), outcome.accumulatedText()));
            return err;
        } catch (Exception ex) {
            long latency = System.currentTimeMillis() - start;
            boolean userCancelled = userCancel.isCancelled();
            boolean isTimeout = timedOut.get() && !userCancelled;
            ProviderErrorMapper.MappedError mapped = isTimeout
                    ? new ProviderErrorMapper.MappedError("TIMEOUT", ProviderErrorCode.TIMEOUT,
                            providerKey() + " stream timed out.", true, null)
                    : ProviderErrorMapper.mapException(providerKey(), ex, userCancelled);
            if (!userCancelled && shouldTripCircuit(mapped.code())) {
                circuitBreaker.recordFailure();
            }
            ProviderResponse err = errorResponse(modelCode, mapped.status(), mapped.code(),
                    mapped.message(), mapped.retryable(), latency);
            listener.accept(new StreamEvent.Error(providerKey(), modelCode, err.errorCode(), err.errorMessage(), err.retryable(), ""));
            return err;
        } finally {
            timeoutTask.cancel(false);
            concurrencyGate.release();
        }
    }

    protected HttpRequest.Builder basePost(String url, ProviderRequest request) {
        return HttpRequest.newBuilder()
                .uri(URI.create(url))
                .timeout(effectiveTimeout(request))
                .header("Content-Type", "application/json");
    }

    protected Map<String, Object> parseJsonMap(String raw) throws Exception {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        return JSON.readValue(raw, MAP_TYPE);
    }

    protected String toJson(Object body) throws Exception {
        return JSON.writeValueAsString(body);
    }

    private boolean shouldTripCircuit(ProviderErrorCode code) {
        return code == ProviderErrorCode.TIMEOUT
                || code == ProviderErrorCode.UPSTREAM_ERROR
                || code == ProviderErrorCode.STREAM_INTERRUPTED;
    }

    private void sleepBackoff(int attempt, Long retryAfterMs, CancellationToken cancel) {
        long base = reliability.getInitialBackoffMs() * (1L << Math.min(attempt - 1, 5));
        long capped = Math.min(base, reliability.getMaxBackoffMs());
        long jittered = ThreadLocalRandom.current().nextLong(Math.max(1L, capped / 2), capped + 1);
        long delay = retryAfterMs != null ? Math.min(retryAfterMs, reliability.getMaxBackoffMs()) : jittered;
        long deadline = System.currentTimeMillis() + delay;
        while (System.currentTimeMillis() < deadline && !cancel.isCancelled()) {
            try {
                Thread.sleep(Math.min(25L, Math.max(1L, deadline - System.currentTimeMillis())));
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private ProviderResponse unconfiguredResponse(String modelCode) {
        return new ProviderResponse(providerKey(), modelCode, "UNCONFIGURED",
                null, ProviderErrorCode.KEY_MISSING.name(),
                providerKey() + " is not configured.", 0L, null, null, false, null, false, false);
    }

    protected ProviderResponse errorResponse(
            String modelCode, String status, ProviderErrorCode code, String msg, boolean retryable, long latencyMs) {
        return new ProviderResponse(providerKey(), modelCode, status,
                null, code.name(), msg, latencyMs, null, null, retryable, null, false, false);
    }

    protected static String normalizeBaseUrl(String raw, String fallback) {
        String candidate = (raw == null || raw.isBlank()) ? fallback : raw.trim();
        return candidate.replaceAll("/+$", "");
    }
}
