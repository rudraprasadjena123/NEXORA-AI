package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.http.HttpRequest;
import java.util.List;
import java.util.Map;

@Component
public class CerebrasProvider extends AbstractHttpAIProvider {

    public static final String DEFAULT_BASE_URL = "https://api.cerebras.ai/v1";

    private final String apiKey;
    private final String baseUrl;

    @Autowired
    public CerebrasProvider(
            @Value("${nexora.ai.cerebras-api-key:}") String apiKey,
            @Value("${nexora.ai.cerebras-base-url:" + DEFAULT_BASE_URL + "}") String baseUrl,
            ProviderReliabilityConfig reliability) {
        super(reliability);
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.baseUrl = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
    }

    public CerebrasProvider(String apiKey, String baseUrl) {
        this(apiKey, baseUrl, ProviderReliabilityConfig.defaults());
    }

    @Override
    public String providerKey() { return "cerebras"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        List<String> fastTasks = List.of("general", "coding", "education", "writing", "summarization");
        return List.of(
                new ModelMetadata("llama-3.3-70b", "Llama 3.3 70B (Cerebras)", 128_000, allTasks,
                        false, true, true, "low", "llama-3.3-70b"),
                new ModelMetadata("llama3.1-8b", "Llama 3.1 8B (Cerebras)", 128_000, fastTasks,
                        false, true, false, "low", "llama-3.1-8b"),
                new ModelMetadata("gpt-oss-120b", "GPT-OSS 120B (Cerebras)", 128_000, allTasks,
                        false, true, true, "low", "gpt-oss-120b"),
                new ModelMetadata("qwen-3.8-27b", "Qwen 3.8 27B (Cerebras)", 128_000, allTasks,
                        false, true, true, "low", "qwen-3.8-27b")
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return buildHealth(isConfigured(), true,
                "Server-side CEREBRAS_API_KEY configured.",
                "CEREBRAS_API_KEY is not set.");
    }

    @Override
    protected HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/chat/completions", request)
                .header("Authorization", "Bearer " + apiKey)
                .POST(HttpRequest.BodyPublishers.ofString(toJson(OpenAiCompatibleSupport.buildChatBody(request, false, false))))
                .build();
    }

    @Override
    protected HttpRequest buildStreamRequest(ProviderRequest request) throws Exception {
        return basePost(baseUrl + "/chat/completions", request)
                .header("Authorization", "Bearer " + apiKey)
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
                        "Cerebras returned an empty response.", false, latencyMs);
            }
            Integer inTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usage", "prompt_tokens");
            Integer outTok = OpenAiCompatibleSupport.extractNestedInt(resp, "usage", "completion_tokens");
            return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                    text.trim(), null, null, latencyMs, inTok, outTok);
        } catch (Exception ex) {
            return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.MALFORMED_RESPONSE,
                    "Cerebras returned malformed JSON.", false, latencyMs);
        }
    }

    @Override
    protected boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception {
        return OpenAiCompatibleSupport.handleSseChunk(parseJsonMap(data), sink);
    }
}
