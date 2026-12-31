package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.*;

/**
 * Optional local-development Ollama adapter (NDJSON streaming).
 * Disabled by default (OLLAMA_ENABLED=false) and never required on production hosting.
 */
@Component
public class OllamaProvider extends AbstractHttpAIProvider {

    private final boolean enabled;
    private final String baseUrl;

    @Autowired
    public OllamaProvider(
            @Value("${nexora.ai.ollama-enabled:false}") boolean enabled,
            @Value("${nexora.ai.ollama-base-url:}") String baseUrl,
            ProviderReliabilityConfig reliability) {
        super(reliability);
        this.enabled = enabled;
        String normalized = "";
        if (enabled && baseUrl != null && !baseUrl.isBlank()) {
            try {
                URI uri = URI.create(baseUrl.trim());
                if ("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme())) {
                    normalized = baseUrl.trim().replaceAll("/+$", "");
                }
            } catch (IllegalArgumentException ignored) {
                normalized = "";
            }
        }
        this.baseUrl = normalized;
    }

    public OllamaProvider(boolean enabled, String baseUrl) {
        this(enabled, baseUrl, ProviderReliabilityConfig.defaults());
    }

    @Override
    public String providerKey() { return "ollama"; }

    @Override
    public boolean isEnabled() { return enabled; }

    @Override
    public boolean isConfigured() { return enabled && !baseUrl.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        return List.of(
                new ModelMetadata("llama3.2:latest", "Llama 3.2 (Local)", 32_768, allTasks,
                        false, true, false, "local", "llama-3.2"),
                new ModelMetadata("qwen2.5:7b", "Qwen 2.5 7B (Local)", 32_768, allTasks,
                        false, true, false, "local", "qwen-2.5-7b"),
                new ModelMetadata("deepseek-r1:8b", "DeepSeek R1 8B (Local)", 32_768, allTasks,
                        false, true, true, "local", "deepseek-r1-8b"),
                new ModelMetadata("mistral:latest", "Mistral 7B (Local)", 32_768, allTasks,
                        false, true, false, "local", "mistral-7b")
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        if (!enabled) {
            return buildHealth(false, false, "",
                    "Ollama local provider is disabled (OLLAMA_ENABLED=false).");
        }
        if (baseUrl.isEmpty()) {
            return buildHealth(false, true, "", "OLLAMA_BASE_URL is not configured.");
        }
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/api/tags"))
                    .timeout(Duration.ofSeconds(Math.min(5, reliability.getConnectTimeoutSeconds())))
                    .GET()
                    .build();
            HttpResponse<Void> resp = httpClient.send(req, HttpResponse.BodyHandlers.discarding());
            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                return buildHealth(true, true, "Local Ollama daemon reachable.", "");
            }
            return new ProviderHealth(providerKey(), "UNAVAILABLE",
                    "Local Ollama returned HTTP " + resp.statusCode() + ".",
                    circuitBreaker.getState(), getAvgLatencyMs(), true, true);
        } catch (Exception ex) {
            return new ProviderHealth(providerKey(), "UNAVAILABLE",
                    "Local Ollama daemon is not reachable.",
                    circuitBreaker.getState(), getAvgLatencyMs(), true, true);
        }
    }

    @Override
    protected HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/api/chat", request)
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request, false))))
                .build();
    }

    @Override
    protected HttpRequest buildStreamRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/api/chat", request)
                .header("Accept", "application/x-ndjson")
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request, true))))
                .build();
    }

    @Override
    protected boolean isNdjsonStream() { return true; }

    @Override
    protected ProviderResponse parseGenerateResponse(ProviderRequest request, String body, long latencyMs) {
        try {
            Map<String, Object> resp = parseJsonMap(body);
            String text = resp != null && resp.get("message") instanceof Map<?, ?> msg
                    && msg.get("content") instanceof String s ? s.trim() : null;
            if (text == null || text.isEmpty()) {
                return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.EMPTY_RESPONSE,
                        "Ollama returned an empty response.", false, latencyMs);
            }
            Integer inTok = resp.get("prompt_eval_count") instanceof Number n ? n.intValue() : null;
            Integer outTok = resp.get("eval_count") instanceof Number n ? n.intValue() : null;
            return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                    text, null, null, latencyMs, inTok, outTok);
        } catch (Exception ex) {
            return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.MALFORMED_RESPONSE,
                    "Ollama returned malformed JSON.", false, latencyMs);
        }
    }

    @Override
    protected boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception {
        Map<String, Object> chunk = parseJsonMap(data);
        if (chunk == null) return false;
        if (chunk.get("message") instanceof Map<?, ?> msg && msg.get("content") instanceof String text) {
            sink.emitDelta(text);
        }
        boolean done = Boolean.TRUE.equals(chunk.get("done"));
        if (done) {
            Integer inTok = chunk.get("prompt_eval_count") instanceof Number n ? n.intValue() : null;
            Integer outTok = chunk.get("eval_count") instanceof Number n ? n.intValue() : null;
            if (inTok != null || outTok != null) {
                sink.mergeUsage(inTok, outTok);
            }
            return true;
        }
        return false;
    }

    private Map<String, Object> buildBody(ProviderRequest request, boolean stream) {
        List<Map<String, String>> messages = new ArrayList<>();
        if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
            messages.add(Map.of("role", "system", "content", request.systemInstruction()));
        }
        messages.add(Map.of("role", "user", "content", request.prompt()));
        return Map.of(
                "model", request.modelCode(),
                "stream", stream,
                "messages", messages
        );
    }
}
