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
public class OpenAiProvider implements AIProvider {

    private final String apiKey;
    private final RestClient restClient;

    public OpenAiProvider(@Value("${nexora.ai.openai-api-key:}") String apiKey) {
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.restClient = RestClient.builder()
                .baseUrl("https://api.openai.com/v1")
                .build();
    }

    @Override
    public String providerKey() { return "openai"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        return List.of(
                new ModelMetadata("gpt-6.2-sol", "GPT-6.2 Sol (OpenAI)", 1_000_000, allTasks),
                new ModelMetadata("gpt-6.1-terra", "GPT-6.1 Terra (OpenAI)", 1_000_000, allTasks),
                new ModelMetadata("gpt-6-luna", "GPT-6 Luna (OpenAI)", 1_000_000, allTasks)
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return isConfigured()
                ? new ProviderHealth(providerKey(), "HEALTHY", "Server-side OPENAI_API_KEY configured (3 GPT-6 models active).")
                : new ProviderHealth(providerKey(), "UNCONFIGURED", "OPENAI_API_KEY is not set.");
    }

    @Override
    public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
        return CompletableFuture.supplyAsync(() -> {
            long start = System.currentTimeMillis();
            if (!isConfigured()) {
                return new ProviderResponse(providerKey(), request.modelCode(), "UNCONFIGURED",
                        null, "OPENAI_KEY_MISSING", "OPENAI_API_KEY is not configured.", 0, null, null);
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

                String text = GroqProvider.extractOpenAiText(resp);
                if (text == null || text.isBlank()) {
                    return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                            null, "EMPTY_RESPONSE", "OpenAI returned an empty response.",
                            System.currentTimeMillis() - start, null, null);
                }
                Integer inTok = GroqProvider.extractNestedInt(resp, "usage", "prompt_tokens");
                Integer outTok = GroqProvider.extractNestedInt(resp, "usage", "completion_tokens");
                return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                        text.trim(), null, null, System.currentTimeMillis() - start, inTok, outTok);
            } catch (Exception ex) {
                return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                        null, "UPSTREAM_ERROR", "OpenAI request failed.",
                        System.currentTimeMillis() - start, null, null);
            }
        });
    }
}
