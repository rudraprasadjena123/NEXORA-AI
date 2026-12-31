package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.http.HttpRequest;
import java.util.*;

@Component
public class CloudflareWorkersAiProvider extends AbstractHttpAIProvider {

    public static final String DEFAULT_BASE_URL = "https://api.cloudflare.com/client/v4";

    private final String accountId;
    private final String apiToken;
    private final String baseUrl;

    @Autowired
    public CloudflareWorkersAiProvider(
            @Value("${nexora.ai.cloudflare-account-id:}") String accountId,
            @Value("${nexora.ai.cloudflare-api-token:}") String apiToken,
            @Value("${nexora.ai.cloudflare-base-url:" + DEFAULT_BASE_URL + "}") String baseUrl,
            ProviderReliabilityConfig reliability) {
        super(reliability);
        this.accountId = accountId == null ? "" : accountId.trim();
        this.apiToken = apiToken == null ? "" : apiToken.trim();
        this.baseUrl = normalizeBaseUrl(baseUrl, DEFAULT_BASE_URL);
    }

    public CloudflareWorkersAiProvider(String accountId, String apiToken, String baseUrl) {
        this(accountId, apiToken, baseUrl, ProviderReliabilityConfig.defaults());
    }

    @Override
    public String providerKey() { return "cloudflare"; }

    @Override
    public boolean isConfigured() { return !accountId.isEmpty() && !apiToken.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        List<String> fastTasks = List.of("general", "coding", "education", "writing", "summarization");
        List<String> visionTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning", "vision");
        return List.of(
                new ModelMetadata("@cf/meta/llama-3.3-70b-instruct-fp8-fast",
                        "Llama 3.3 70B FP8 (Cloudflare)", 128_000, allTasks,
                        false, true, true, "low", "llama-3.3-70b"),
                new ModelMetadata("@cf/meta/llama-3.1-8b-instruct",
                        "Llama 3.1 8B (Cloudflare)", 128_000, fastTasks,
                        false, true, false, "low", "llama-3.1-8b"),
                new ModelMetadata("@cf/meta/llama-4-scout-17b-16e-instruct",
                        "Llama 4 Scout 17B (Cloudflare)", 128_000, visionTasks,
                        true, true, true, "low", "llama-4-scout-17b")
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return buildHealth(isConfigured(), true,
                "Server-side Cloudflare Workers AI credentials configured.",
                "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not set.");
    }

    @Override
    protected HttpRequest buildGenerateRequest(ProviderRequest request) throws Exception {
        String url = baseUrl + "/accounts/" + accountId + "/ai/run/" + request.modelCode();
        return basePost(url, request)
                .header("Authorization", "Bearer " + apiToken)
                .POST(HttpRequest.BodyPublishers.ofString(toJson(buildBody(request, false))))
                .build();
    }

    @Override
    protected HttpRequest buildStreamRequest(ProviderRequest request) throws Exception {
        String url = baseUrl + "/accounts/" + accountId + "/ai/run/" + request.modelCode();
        return basePost(url, request)
                .header("Authorization", "Bearer " + apiToken)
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
            String text = extractCloudflareText(resp);
            if (text == null || text.isBlank()) {
                return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.EMPTY_RESPONSE,
                        "Cloudflare Workers AI returned an empty response.", false, latencyMs);
            }
            return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                    text.trim(), null, null, latencyMs, null, null);
        } catch (Exception ex) {
            return errorResponse(request.modelCode(), "ERROR", ProviderErrorCode.MALFORMED_RESPONSE,
                    "Cloudflare Workers AI returned malformed JSON.", false, latencyMs);
        }
    }

    @Override
    protected boolean handleStreamChunk(String eventName, String data, SseStreamReader.ChunkSink sink) throws Exception {
        Map<String, Object> chunk = parseJsonMap(data);
        if (chunk == null) return false;
        if (chunk.get("response") instanceof String text && !text.isEmpty()) {
            sink.emitDelta(text);
        } else if (chunk.get("result") instanceof Map<?, ?> result
                && result.get("response") instanceof String nested && !nested.isEmpty()) {
            sink.emitDelta(nested);
        }
        return false;
    }

    private Map<String, Object> buildBody(ProviderRequest request, boolean stream) {
        List<Map<String, String>> messages = new ArrayList<>();
        if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
            messages.add(Map.of("role", "system", "content", request.systemInstruction()));
        }
        messages.add(Map.of("role", "user", "content", request.prompt()));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("messages", messages);
        body.put("stream", stream);
        if (request.maxOutputTokens() != null && request.maxOutputTokens() > 0) {
            body.put("max_tokens", request.maxOutputTokens());
        }
        if (request.temperature() != null) {
            body.put("temperature", request.temperature());
        }
        return body;
    }

    static String extractCloudflareText(Map<String, Object> resp) {
        if (resp == null) return null;
        if (resp.get("result") instanceof Map<?, ?> result && result.get("response") instanceof String s) {
            return s;
        }
        return null;
    }
}
