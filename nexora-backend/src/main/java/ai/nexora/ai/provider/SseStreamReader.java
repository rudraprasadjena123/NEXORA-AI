package ai.nexora.ai.provider;

import ai.nexora.ai.provider.AIProvider.CancellationToken;
import ai.nexora.ai.provider.AIProvider.ProviderErrorCode;
import ai.nexora.ai.provider.AIProvider.StreamEvent;
import ai.nexora.ai.provider.AIProvider.TokenUsage;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;

/**
 * True line-by-line SSE and NDJSON stream reader.
 * - Forwards tokens immediately as each upstream line arrives (zero full-response buffering).
 * - Hooks CancellationToken directly to InputStream.close() to abort upstream connections immediately.
 * - Preserves partial text honestly on mid-stream errors or client disconnects.
 */
public final class SseStreamReader {

    private SseStreamReader() {}

    @FunctionalInterface
    public interface StreamChunkHandler {
        /**
         * Processes a single SSE `data:` payload (or NDJSON line) and emits any text delta / usage.
         * @return true when the upstream stream signaled logical completion.
         */
        boolean onData(String eventName, String data, ChunkSink sink) throws Exception;
    }

    public static final class ChunkSink {
        private final String providerKey;
        private final String modelCode;
        private final Consumer<StreamEvent> listener;
        private final StringBuilder accumulated = new StringBuilder();
        private final long startMs;
        private Long ttftMs = null;
        private Integer inputTokens = null;
        private Integer outputTokens = null;

        public ChunkSink(String providerKey, String modelCode, Consumer<StreamEvent> listener, long startMs) {
            this.providerKey = providerKey;
            this.modelCode = modelCode;
            this.listener = listener;
            this.startMs = startMs;
        }

        public void emitDelta(String chunk) {
            if (chunk == null || chunk.isEmpty()) return;
            if (ttftMs == null) {
                ttftMs = System.currentTimeMillis() - startMs;
            }
            accumulated.append(chunk);
            listener.accept(new StreamEvent.Delta(providerKey, modelCode, chunk));
        }

        public void mergeUsage(Integer inTok, Integer outTok) {
            if (inTok != null) this.inputTokens = inTok;
            if (outTok != null) this.outputTokens = outTok;
            if (inTok != null || outTok != null) {
                listener.accept(new StreamEvent.Usage(providerKey, modelCode,
                        new TokenUsage(this.inputTokens, this.outputTokens)));
            }
        }

        public String getAccumulatedText() { return accumulated.toString(); }
        public Long getTtftMs() { return ttftMs; }
        public Integer getInputTokens() { return inputTokens; }
        public Integer getOutputTokens() { return outputTokens; }
    }

    public record StreamOutcome(
            boolean completed,
            boolean cancelled,
            String accumulatedText,
            Long ttftMs,
            Integer inputTokens,
            Integer outputTokens,
            ProviderErrorCode errorCode,
            String errorMessage
    ) {}

    public static StreamOutcome readSse(
            InputStream inputStream,
            String providerKey,
            String modelCode,
            long startMs,
            CancellationToken cancellation,
            Consumer<StreamEvent> listener,
            StreamChunkHandler handler) {
        return readInternal(inputStream, providerKey, modelCode, startMs, cancellation, listener, handler, true);
    }

    public static StreamOutcome readNdjson(
            InputStream inputStream,
            String providerKey,
            String modelCode,
            long startMs,
            CancellationToken cancellation,
            Consumer<StreamEvent> listener,
            StreamChunkHandler handler) {
        return readInternal(inputStream, providerKey, modelCode, startMs, cancellation, listener, handler, false);
    }

    private static StreamOutcome readInternal(
            InputStream inputStream,
            String providerKey,
            String modelCode,
            long startMs,
            CancellationToken cancellation,
            Consumer<StreamEvent> listener,
            StreamChunkHandler handler,
            boolean sseFormat) {

        ChunkSink sink = new ChunkSink(providerKey, modelCode, listener, startMs);
        cancellation.onCancel(() -> {
            try {
                inputStream.close();
            } catch (IOException ignored) {
                // Closing upstream socket on cancel
            }
        });

        try (BufferedReader reader = new BufferedReader(new InputStreamReader(inputStream, StandardCharsets.UTF_8))) {
            String line;
            String currentEvent = "";
            StringBuilder sseData = new StringBuilder();
            boolean logicallyDone = false;

            while ((line = reader.readLine()) != null) {
                if (cancellation.isCancelled()) {
                    return new StreamOutcome(false, true, sink.getAccumulatedText(), sink.getTtftMs(),
                            sink.getInputTokens(), sink.getOutputTokens(),
                            ProviderErrorCode.CANCELLED, "Stream cancelled by client or timeout.");
                }

                if (!sseFormat) {
                    String trimmed = line.trim();
                    if (trimmed.isEmpty()) continue;
                    boolean done = handler.onData("", trimmed, sink);
                    if (done) {
                        logicallyDone = true;
                        break;
                    }
                    continue;
                }

                if (line.isEmpty()) {
                    if (!sseData.isEmpty()) {
                        String payload = sseData.toString().trim();
                        sseData.setLength(0);
                        String evt = currentEvent;
                        currentEvent = "";
                        if ("[DONE]".equals(payload)) {
                            logicallyDone = true;
                            break;
                        }
                        if (!payload.isEmpty()) {
                            boolean done = handler.onData(evt, payload, sink);
                            if (done) {
                                logicallyDone = true;
                                break;
                            }
                        }
                    } else {
                        currentEvent = "";
                    }
                    continue;
                }

                if (line.startsWith(":")) {
                    continue; // SSE comment / keep-alive heartbeat
                }
                if (line.startsWith("event:")) {
                    currentEvent = line.substring(6).trim();
                } else if (line.startsWith("data:")) {
                    if (!sseData.isEmpty()) sseData.append('\n');
                    sseData.append(line.substring(5).trim());
                }
            }

            // Flush trailing SSE frame if server closed stream right after `data:` without blank line
            if (sseFormat && !logicallyDone && !sseData.isEmpty()) {
                String payload = sseData.toString().trim();
                if ("[DONE]".equals(payload)) {
                    logicallyDone = true;
                } else if (!payload.isEmpty()) {
                    logicallyDone = handler.onData(currentEvent, payload, sink);
                }
            }

            if (cancellation.isCancelled()) {
                return new StreamOutcome(false, true, sink.getAccumulatedText(), sink.getTtftMs(),
                        sink.getInputTokens(), sink.getOutputTokens(),
                        ProviderErrorCode.CANCELLED, "Stream cancelled.");
            }
            if (sink.getAccumulatedText().isEmpty()) {
                return new StreamOutcome(false, false, "", sink.getTtftMs(),
                        sink.getInputTokens(), sink.getOutputTokens(),
                        ProviderErrorCode.EMPTY_RESPONSE, "Upstream stream ended without emitting any text.");
            }
            return new StreamOutcome(true, false, sink.getAccumulatedText(), sink.getTtftMs(),
                    sink.getInputTokens(), sink.getOutputTokens(), null, null);
        } catch (IOException ex) {
            if (cancellation.isCancelled()) {
                return new StreamOutcome(false, true, sink.getAccumulatedText(), sink.getTtftMs(),
                        sink.getInputTokens(), sink.getOutputTokens(),
                        ProviderErrorCode.CANCELLED, "Stream cancelled.");
            }
            return new StreamOutcome(false, false, sink.getAccumulatedText(), sink.getTtftMs(),
                    sink.getInputTokens(), sink.getOutputTokens(),
                    ProviderErrorCode.STREAM_INTERRUPTED, "Upstream stream disconnected before completion.");
        } catch (Exception ex) {
            return new StreamOutcome(false, false, sink.getAccumulatedText(), sink.getTtftMs(),
                    sink.getInputTokens(), sink.getOutputTokens(),
                    ProviderErrorCode.MALFORMED_RESPONSE, "Malformed chunk received from upstream stream.");
        }
    }
}
