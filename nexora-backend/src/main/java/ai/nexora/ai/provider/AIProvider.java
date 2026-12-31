package ai.nexora.ai.provider;

import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * Unified contract for all NEXORA AI model providers.
 * Normalizes requests, responses, streaming events, errors, token usage, capabilities,
 * metadata, availability, and latency so controllers contain zero provider-specific logic.
 */
public interface AIProvider {

    enum ProviderErrorCode {
        KEY_MISSING,
        AUTH_FAILED,
        RATE_LIMITED,
        TIMEOUT,
        CIRCUIT_OPEN,
        UPSTREAM_ERROR,
        EMPTY_RESPONSE,
        MALFORMED_RESPONSE,
        CANCELLED,
        STREAM_INTERRUPTED,
        UNSUPPORTED_MODEL,
        CONCURRENCY_LIMIT
    }

    enum CircuitState {
        CLOSED,
        OPEN,
        HALF_OPEN
    }

    record TokenUsage(Integer inputTokens, Integer outputTokens) {
        public static final TokenUsage EMPTY = new TokenUsage(null, null);
    }

    record ModelMetadata(
            String modelCode,
            String displayName,
            int contextWindow,
            List<String> capabilities,
            boolean supportsVision,
            boolean supportsStreaming,
            boolean judgeEligible,
            String relativeCostTier,
            String underlyingFamily
    ) {
        /** Backward-compatible 4-arg constructor for tests and legacy callers. */
        public ModelMetadata(String modelCode, String displayName, int contextWindow, List<String> capabilities) {
            this(modelCode, displayName, contextWindow, capabilities,
                    false, true, false, "unknown", modelCode);
        }
    }

    /**
     * Thread-safe cooperative cancellation handle. Registering an HTTP InputStream close hook
     * guarantees that client disconnects abort upstream provider sockets immediately.
     */
    final class CancellationToken {
        private final AtomicBoolean cancelled = new AtomicBoolean(false);
        private final List<Runnable> hooks = new CopyOnWriteArrayList<>();

        public boolean isCancelled() {
            return cancelled.get();
        }

        public void cancel() {
            if (cancelled.compareAndSet(false, true)) {
                for (Runnable hook : hooks) {
                    try {
                        hook.run();
                    } catch (Exception ignored) {
                        // Best-effort abort hook
                    }
                }
            }
        }

        public void onCancel(Runnable hook) {
            if (hook == null) return;
            if (cancelled.get()) {
                try {
                    hook.run();
                } catch (Exception ignored) {
                    // Best-effort abort hook
                }
            } else {
                hooks.add(hook);
            }
        }

        public static CancellationToken none() {
            return new CancellationToken();
        }
    }

    record ProviderRequest(
            String modelCode,
            String prompt,
            String systemInstruction,
            int timeoutSeconds,
            Integer maxOutputTokens,
            Double temperature,
            boolean requireVision,
            CancellationToken cancellation
    ) {
        /** Backward-compatible 4-arg constructor. */
        public ProviderRequest(String modelCode, String prompt, String systemInstruction, int timeoutSeconds) {
            this(modelCode, prompt, systemInstruction, timeoutSeconds, null, null, false, CancellationToken.none());
        }

        public CancellationToken effectiveCancellation() {
            return cancellation == null ? CancellationToken.none() : cancellation;
        }
    }

    record ProviderResponse(
            String providerKey,
            String modelCode,
            String status,
            String text,
            String errorCode,
            String errorMessage,
            long latencyMs,
            Integer inputTokens,
            Integer outputTokens,
            boolean retryable,
            Long timeToFirstTokenMs,
            boolean partialResponse,
            boolean fallbackUsed
    ) {
        /** Backward-compatible 9-arg constructor. */
        public ProviderResponse(
                String providerKey,
                String modelCode,
                String status,
                String text,
                String errorCode,
                String errorMessage,
                long latencyMs,
                Integer inputTokens,
                Integer outputTokens) {
            this(providerKey, modelCode, status, text, errorCode, errorMessage,
                    latencyMs, inputTokens, outputTokens, false, null, false, false);
        }

        public ProviderResponse withFallbackUsed(boolean flag) {
            return new ProviderResponse(providerKey, modelCode, status, text, errorCode, errorMessage,
                    latencyMs, inputTokens, outputTokens, retryable, timeToFirstTokenMs, partialResponse, flag);
        }
    }

    record ProviderHealth(
            String providerKey,
            String status,
            String detail,
            CircuitState circuitState,
            Double avgLatencyMs,
            boolean configured,
            boolean enabled
    ) {
        /** Backward-compatible 3-arg constructor. */
        public ProviderHealth(String providerKey, String status, String detail) {
            this(providerKey, status, detail, CircuitState.CLOSED, null,
                    "HEALTHY".equals(status) || "DEGRADED".equals(status),
                    !"UNCONFIGURED".equals(status));
        }
    }

    sealed interface StreamEvent permits StreamEvent.Start, StreamEvent.Delta, StreamEvent.Usage, StreamEvent.Done, StreamEvent.Error {
        String providerKey();
        String modelCode();

        record Start(String providerKey, String modelCode, String modelDisplayName) implements StreamEvent {}
        record Delta(String providerKey, String modelCode, String chunk) implements StreamEvent {}
        record Usage(String providerKey, String modelCode, TokenUsage usage) implements StreamEvent {}
        record Done(String providerKey, String modelCode, ProviderResponse response) implements StreamEvent {}
        record Error(
                String providerKey,
                String modelCode,
                String errorCode,
                String errorMessage,
                boolean retryable,
                String partialText
        ) implements StreamEvent {}
    }

    String providerKey();

    boolean isConfigured();

    default boolean isEnabled() {
        return true;
    }

    List<ModelMetadata> listModels();

    ProviderHealth checkAvailability();

    CompletableFuture<ProviderResponse> generate(ProviderRequest request);

    /**
     * Streams tokens from the upstream provider as they arrive.
     * Implementations must NEVER buffer a full response and emit it as a single delta.
     */
    CompletableFuture<ProviderResponse> stream(ProviderRequest request, Consumer<StreamEvent> listener);
}
