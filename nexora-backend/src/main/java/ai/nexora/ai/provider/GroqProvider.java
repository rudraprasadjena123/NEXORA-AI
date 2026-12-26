package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

@Component
public class GroqProvider implements AIProvider {

    private final String apiKey;
    private final RestClient restClient;

    public GroqProvider(@Value("${nexora.ai.groq-api-key:}") String apiKey) {
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.restClient = RestClient.builder()
                .baseUrl("https://api.groq.com/openai/v1")
                .build();
    }

    @Override
    public String providerKey() { return "groq"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        return List.of(
                new ModelMetadata("openai/gpt-oss-120b", "GPT-OSS 120B (Groq)", 131_072, allTasks),
                new ModelMetadata("openai/gpt-oss-20b", "GPT-OSS 20B (Groq)", 131_072, allTasks),
                new ModelMetadata("qwen/qwen3.8-27b", "Qwen 3.8 27B (Groq)", 131_072, allTasks)
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return isConfigured()
                ? new ProviderHealth(providerKey(), "HEALTHY", "Server-side Groq key configured.")
                : new ProviderHealth(providerKey(), "UNCONFIGURED", "GROQ_API_KEY is not set.");
    }

    @Override
    public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
        return CompletableFuture.supplyAsync(() -> {
            long start = System.currentTimeMillis();
            if (!isConfigured()) {
                return new ProviderResponse(providerKey(), request.modelCode(), "UNCONFIGURED",
                        null, "GROQ_KEY_MISSING", "GROQ_API_KEY is not configured.", 0, null, null);
            }
            try {
                List<Map<String, String>> messages = new ArrayList<>();
                if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
                    messages.add(Map.of("role", "system", "content", request.systemInstruction()));
                }
                messages.add(Map.of("role", "user", "content", request.prompt()));

                @SuppressWarnings("unchecked")
                Map<String, Object> resp = restClient.post()
                        .uri("/chat/completions")
                        .header("Authorization", "Bearer " + apiKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of("model", request.modelCode(), "messages", messages))
                        .retrieve()
                        .body(Map.class);

                String text = extractOpenAiText(resp);
                if (text == null || text.isBlank()) {
                    return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                            null, "EMPTY_RESPONSE", "Groq returned an empty response.",
                            System.currentTimeMillis() - start, null, null);
                }
                Integer inTok = extractNestedInt(resp, "usage", "prompt_tokens");
                Integer outTok = extractNestedInt(resp, "usage", "completion_tokens");
                return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                        text.trim(), null, null, System.currentTimeMillis() - start, inTok, outTok);
            } catch (Exception ex) {
                return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                        null, "UPSTREAM_ERROR", "Groq request failed.",
                        System.currentTimeMillis() - start, null, null);
            }
        });
    }

    static String extractOpenAiText(Map<String, Object> resp) {
        if (resp == null) return null;
        if (!(resp.get("choices") instanceof List<?> choices) || choices.isEmpty()) return null;
        if (!(choices.get(0) instanceof Map<?, ?> first)) return null;
        if (!(first.get("message") instanceof Map<?, ?> msg)) return null;
        return msg.get("content") instanceof String s ? s : null;
    }

    static Integer extractNestedInt(Map<String, Object> resp, String parentKey, String key) {
        if (resp == null) return null;
        if (resp.get(parentKey) instanceof Map<?, ?> nested && nested.get(key) instanceof Number n) {
            return n.intValue();
        }
        return null;
    }
}
