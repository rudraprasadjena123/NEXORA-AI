package ai.nexora.ai.provider;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

@Component
public class AnthropicProvider implements AIProvider {

    private static final String ANTHROPIC_VERSION = "2023-06-01";

    private final String apiKey;
    private final RestClient restClient;

    public AnthropicProvider(@Value("${nexora.ai.anthropic-api-key:}") String apiKey) {
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.restClient = RestClient.builder()
                .baseUrl("https://api.anthropic.com/v1")
                .build();
    }

    @Override
    public String providerKey() { return "anthropic"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        return List.of(
                new ModelMetadata("claude-sonnet-5-6", "Claude Sonnet 5.6", 1_000_000, allTasks),
                new ModelMetadata("claude-haiku-5-5", "Claude Haiku 5.5", 1_000_000, allTasks),
                new ModelMetadata("claude-opus-5-6", "Claude Opus 5.6", 1_000_000, allTasks)
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return isConfigured()
                ? new ProviderHealth(providerKey(), "HEALTHY", "Server-side ANTHROPIC_API_KEY configured (3 Claude 5 models active).")
                : new ProviderHealth(providerKey(), "UNCONFIGURED", "ANTHROPIC_API_KEY is not set.");
    }

    @Override
    public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
        return CompletableFuture.supplyAsync(() -> {
            long start = System.currentTimeMillis();
            if (!isConfigured()) {
                return new ProviderResponse(providerKey(), request.modelCode(), "UNCONFIGURED",
                        null, "ANTHROPIC_KEY_MISSING", "ANTHROPIC_API_KEY is not configured.", 0, null, null);
            }
            try {
                Map<String, Object> body = new LinkedHashMap<>();
                body.put("model", request.modelCode());
                body.put("max_tokens", 2048);
                if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
                    body.put("system", request.systemInstruction());
                }
                body.put("messages", List.of(Map.of("role", "user", "content", request.prompt())));

                @SuppressWarnings("unchecked")
                Map<String, Object> resp = restClient.post()
                        .uri("/messages")
                        .header("x-api-key", apiKey)
                        .header("anthropic-version", ANTHROPIC_VERSION)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(body)
                        .retrieve()
                        .body(Map.class);

                String text = extractAnthropicText(resp);
                if (text == null || text.isBlank()) {
                    return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                            null, "EMPTY_RESPONSE", "Anthropic returned an empty response.",
                            System.currentTimeMillis() - start, null, null);
                }
                Integer inTok = GroqProvider.extractNestedInt(resp, "usage", "input_tokens");
                Integer outTok = GroqProvider.extractNestedInt(resp, "usage", "output_tokens");
                return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                        text.trim(), null, null, System.currentTimeMillis() - start, inTok, outTok);
            } catch (Exception ex) {
                return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                        null, "UPSTREAM_ERROR", "Anthropic request failed.",
                        System.currentTimeMillis() - start, null, null);
            }
        });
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
