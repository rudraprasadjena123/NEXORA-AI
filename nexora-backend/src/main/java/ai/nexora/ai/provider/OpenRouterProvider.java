package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.http.HttpRequest;
import java.util.List;
import java.util.Map;

@Component
public class OpenRouterProvider extends AbstractHttpAIProvider {

    public static final String DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";

    private final String apiKey;
    private final String baseUrl;

    @Autowired
    public OpenRouterProvider(
            @Value("${nexora.ai.openrouter-api-key:}") String apiKey,
            @Value("${nexora.ai.openrouter-base-url:" + DEFAULT_BASE_URL + "}") String baseUrl,
            ProviderReliabilityConfig reliability) {
        super(reliability);
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.baseUrl = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
    }

    public OpenRouterProvider(String apiKey, String baseUrl) {
        this(apiKey, baseUrl, ProviderReliabilityConfig.defaults());
    }

    @Override
    public String providerKey() { return "openrouter"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        List<String> visionTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning", "vision");
        return List.of(
                new ModelMetadata("openrouter/free", "OpenRouter Free Auto", 128_000, allTasks,
                        false, true, false, "free", "openrouter-free"),
                new ModelMetadata("nvidia/nemotron-3-ultra-550b-a55b:free", "Nemotron 3 Ultra 550B (Free)", 128_000, allTasks,
                        false, true, true, "free", "nemotron-3-ultra-550b"),
                new ModelMetadata("nvidia/nemotron-3.5-super-vl:free", "Nemotron 3.5 Super VL (Free)", 128_000, visionTasks,
                        true, true, true, "free", "nemotron-3.5-super-vl"),
                new ModelMetadata("nvidia/nemotron-3.5-lightning:free", "Nemotron 3.5 Lightning (Free)", 128_000, allTasks,
                        false, true, false, "free", "nemotron-3.5-lightning")
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return buildHealth(isConfigured(), true,
                "Server-side OPENROUTER_API_KEY configured.",
                "OPENROUTER_API_KEY is not set.");
    }

    @Override
    protected HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/chat/completions", request)
                .header("Authorization", "Bearer " + apiKey)
                .header("X-Title", "NEXORA AI")
                .POST(HttpRequest.BodyPublishers.ofString(toJson(OpenAiCompatibleSupport.buildChatBody(request, false, false))))
                .build();
    }

    @Override
    protected HttpRequest buildStreamRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/chat/completions", request)
                .header("Authorization", "Bearer " + apiKey)
                .header("X-Title", "NEXORA AI")
                .header("Accept", "text/event-stream")
                .POST(HttpRequest.BodyPublishers.ofString(toJson(OpenAiCompatibleSupport.buildChatBody(request, true, false))))
                .build();
    }

    @Override
    protected boolean isNdjsonStream() { return false; }

    @Override
    protected ProviderResponse parseGenerateResponse(ProviderRequest request, String body, long latencyMs) {
        try {
            Map<String, Object> resp = parseJsonMap(body);
            String text = OpenAiCompatibleSupport.extractText(resp);
            if (text == null || text.isBlank()) {
                return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.EMPTY_RESPONSE,
                        "OpenRouter returned an empty response.", false, latencyMs);
            }
            Integer inTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usage", "prompt_tokens");
            Integer outTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usage", "completion_tokens");
            return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                    text.trim(), null, null, latencyMs, inTok, outTok);
        } catch (Exception ex) {
            return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.MALFORMED_RESPONSE,
                    "OpenRouter returned malformed JSON.", false, latencyMs);
        }
    }

    @Override
    protected boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception {
        return OpenAiCompatibleSupport.handleSseChunk(parseJsonMap(data), sink);
    }
}
