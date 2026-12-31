package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.http.HttpRequest;
import java.util.*;

@Component
public class GeminiProvider extends AbstractHttpAIProvider {

    public static final String DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";

    private final String apiKey;
    private final String baseUrl;

    @Autowired
    public GeminiProvider(
            @Value("${nexora.ai.gemini-api-key:}") String apiKey,
            @Value("${nexora.ai.gemini-base-url:" + DEFAULT_BASE_URL + "}") String baseUrl,
            ProviderReliabilityConfig reliability) {
        super(reliability);
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.baseUrl = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
    }

    public GeminiProvider(String apiKey, String baseUrl) {
        this(apiKey, baseUrl, ProviderReliabilityConfig.defaults());
    }

    @Override
    public String providerKey() { return "gemini"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning", "vision");
        return List.of(
                new ModelMetadata("gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite", 1_000_000, allTasks,
                        true, true, true, "low", "gemini-3.5-flash-lite"),
                new ModelMetadata("gemini-4-hydrogen", "Gemini 4 Hydrogen", 1_000_000, allTasks,
                        true, true, true, "medium", "gemini-4-hydrogen"),
                new ModelMetadata("gemini-helium", "Gemini Helium", 1_000_000, allTasks,
                        true, true, true, "medium", "gemini-helium"),
                new ModelMetadata("gemini-4-carbon", "Gemini 4 Carbon", 1_000_000, allTasks,
                        true, true, true, "high", "gemini-4-carbon")
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return buildHealth(isConfigured(), true,
                "Server-side GEMINI_API_KEY configured.",
                "GEMINI_API_KEY is not set.");
    }

    @Override
    protected HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/v1beta/models/" + request.modelCode() + ":generateContent", request)
                .header("x-goog-api-key", apiKey)
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request))))
                .build();
    }

    @Override
    protected HttpRequest buildStreamRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/v1beta/models/" + request.modelCode() + ":streamGenerateContent?alt=sse", request)
                .header("x-goog-api-key", apiKey)
                .header("Accept", "text/event-stream")
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request))))
                .build();
    }

    @Override
    protected boolean isNdjsonStream() { return false; }

    @Override
    protected ProviderResponse parseGenerateResponse(ProviderRequest request, String body, long latencyMs) {
        try {
            Map<String, Object> resp = parseJsonMap(body);
            String text = extractText(resp);
            if (text == null || text.isBlank()) {
                return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.EMPTY_RESPONSE,
                        "Gemini returned an empty response.", false, latencyMs);
            }
            Integer inTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usageMetadata", "promptTokenCount");
            Integer outTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usageMetadata", "candidatesTokenCount");
            return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                    text.trim(), null, null, latencyMs, inTok, outTok);
        } catch (Exception ex) {
            return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.MALFORMED_RESPONSE,
                    "Gemini returned malformed JSON.", false, latencyMs);
        }
    }

    @Override
    protected boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception {
        Map<String, Object> chunk = parseJsonMap(data);
        String text = extractText(chunk);
        if (text != null && !text.isEmpty()) {
            sink.emitDelta(text);
        }
        Integer inTok = OpenAiCompatibleSupport.extractNestedInt(chunk, "usageMetadata", "promptTokenCount");
        Integer outTok = OpenAiCompatibleSupport.extractNestedInt(chunk, "usageMetadata", "candidatesTokenCount");
        if (inTok != null || outTok != null) {
            sink.mergeUsage(inTok, outTok);
        }
        return false;
    }

    private Map<String, Object> buildBody(ProviderRequest request) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("contents", List.of(Map.of("role", "user", "parts", List.of(Map.of("text", request.prompt())))));
        if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
            body.put("systemInstruction", Map.of("parts", List.of(Map.of("text", request.systemInstruction()))));
        }
        Map<String, Object> genConfig = new LinkedHashMap<>();
        if (request.maxOutputTokens() != null && request.maxOutputTokens() > 0) {
            genConfig.put("maxOutputTokens", request.maxOutputTokens());
        }
        if (request.temperature() != null) {
            genConfig.put("temperature", request.temperature());
        }
        if (!genConfig.isEmpty()) {
            body.put("generationConfig", genConfig);
        }
        return body;
    }

    private String extractText(Map<String, Object> resp) {
        if (resp == null || !(resp.get("candidates") instanceof List<?> candidates) || candidates.isEmpty()) {
            return null;
        }
        if (!(candidates.get(0) instanceof Map<?, ?> first)) return null;
        if (!(first.get("content") instanceof Map<?, ?> content)) return null;
        if (!(content.get("parts") instanceof List<?> parts)) return null;
        StringBuilder sb = new StringBuilder();
        for (Object part : parts) {
            if (part instanceof Map<?, ?> p && p.get("text") instanceof String t) {
                sb.append(t);
            }
        }
        return sb.toString();
    }
}
