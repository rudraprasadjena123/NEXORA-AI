package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.http.HttpRequest;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Component
public class AnthropicProvider extends AbstractHttpAIProvider {

    public static final String DEFAULT_BASE_URL = "https://api.anthropic.com/v1";
    private static final String ANTHROPIC_VERSION = "2023-06-01";

    private final String apiKey;
    private final String baseUrl;

    @Autowired
    public AnthropicProvider(
            @Value("${nexora.ai.anthropic-api-key:}") String apiKey,
            @Value("${nexora.ai.anthropic-base-url:" + DEFAULT_BASE_URL + "}") String baseUrl,
            ProviderReliabilityConfig reliability) {
        super(reliability);
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.baseUrl = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
    }

    public AnthropicProvider(String apiKey, String baseUrl) {
        this(apiKey, baseUrl, ProviderReliabilityConfig.defaults());
    }

    @Override
    public String providerKey() { return "anthropic"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> visionTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning", "vision");
        return List.of(
                new ModelMetadata("claude-sonnet-5-6", "Claude Sonnet 5.6", 1_000_000, visionTasks,
                        true, true, true, "medium", "claude-sonnet-5-6"),
                new ModelMetadata("claude-haiku-5-5", "Claude Haiku 5.5", 1_000_000, visionTasks,
                        true, true, false, "low", "claude-haiku-5-5"),
                new ModelMetadata("claude-opus-5-6", "Claude Opus 5.6", 1_000_000, visionTasks,
                        true, true, true, "high", "claude-opus-5-6")
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return buildHealth(isConfigured(), true,
                "Server-side ANTHROPIC_API_KEY configured.",
                "ANTHROPIC_API_KEY is not set.");
    }

    @Override
    protected HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/messages", request)
                .header("x-api-key", apiKey)
                .header("anthropic-version", ANTHROPIC_VERSION)
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request, false))))
                .build();
    }

    @Override
    protected HttpRequest buildStreamRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/messages", request)
                .header("x-api-key", apiKey)
                .header("anthropic-version", ANTHROPIC_VERSION)
                .header("Accept", "text/event-stream")
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request, true))))
                .build();
    }

    @Override
    protected boolean isNdjsonStream() { return false; }

    @Override
    protected ProviderResponse parseGenerateResponse(ProviderRequest request, String body, long latencyMs) {
        try {
            Map<String, Object> resp = parseJsonMap(body);
            String text = extractAnthropicText(resp);
            if (text == null || text.isBlank()) {
                return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.EMPTY_RESPONSE,
                        "Anthropic returned an empty response.", false, latencyMs);
            }
            Integer inTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usage", "input_tokens");
            Integer outTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usage", "output_tokens");
            return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                    text.trim(), null, null, latencyMs, inTok, outTok);
        } catch (Exception ex) {
            return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.MALFORMED_RESPONSE,
                    "Anthropic returned malformed JSON.", false, latencyMs);
        }
    }

    @Override
    protected boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception {
        Map<String, Object> payload = parseJsonMap(data);
        if (payload == null) return false;
        String type = payload.get("type") instanceof String t ? t : eventName;

        if ("message_start".equals(type) && payload.get("message") instanceof Map<?, ?> msg) {
            @SuppressWarnings("unchecked")
            Map<String, Object> msgMap = (Map<String, Object>) msg;
            Integer inTok = OpenAiCompatibleSupport.extractNestedInt(msgMap, "usage", "input_tokens");
            if (inTok != null) sink.mergeUsage(inTok, null);
        } else if ("content_block_delta".equals(type) && payload.get("delta") instanceof Map<?, ?> delta) {
            if ("text_delta".equals(delta.get("type")) && delta.get("text") instanceof String text) {
                sink.emitDelta(text);
            }
        } else if ("message_delta".equals(type)) {
            Integer outTok = OpenAiCompatibleSupport.extractNestedInt(payload, "usage", "output_tokens");
            if (outTok != null) sink.mergeUsage(null, outTok);
        } else if ("message_stop".equals(type)) {
            return true;
        }
        return false;
    }

    private Map<String, Object> buildBody(ProviderRequest request, boolean stream) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", request.modelCode());
        body.put("max_tokens", request.maxOutputTokens() != null && request.maxOutputTokens() > 0
                ? request.maxOutputTokens() : 2048);
        body.put("stream", stream);
        if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
            body.put("system", request.systemInstruction());
        }
        if (request.temperature() != null) {
            body.put("temperature", request.temperature());
        }
        body.put("messages", List.of(Map.of("role", "user", "content", request.prompt())));
        return body;
    }

    private static String extractAnthropicText(Map<String, Object> resp) {
        if (resp == null || !(resp.get("content") instanceof List<?> blocks)) return null;
        StringBuilder sb = new StringBuilder();
        for (Object item : blocks) {
            if (item instanceof Map<?, ?> block
                    && "text".equals(block.get("type"))
                    && block.get("text") instanceof String s) {
                if (!sb.isEmpty()) sb.append('\n');
                sb.append(s);
            }
        }
        return sb.toString();
    }
}
