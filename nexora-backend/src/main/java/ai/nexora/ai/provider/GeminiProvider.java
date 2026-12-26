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
public class GeminiProvider implements AIProvider {

    private final String apiKey;
    private final RestClient restClient;

    public GeminiProvider(@Value("${nexora.ai.gemini-api-key:}") String apiKey) {
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.restClient = RestClient.builder()
                .baseUrl("https://generativelanguage.googleapis.com")
                .build();
    }

    @Override
    public String providerKey() { return "gemini"; }

    @Override
    public boolean isConfigured() { return !apiKey.isEmpty(); }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        return List.of(
                new ModelMetadata("gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite", 1_000_000, allTasks),
                new ModelMetadata("gemini-helium", "Gemini Helium", 1_000_000, allTasks),
                new ModelMetadata("gemini-4-hydrogen", "Gemini 4 Hydrogen", 1_000_000, allTasks)
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        return isConfigured()
                ? new ProviderHealth(providerKey(), "HEALTHY", "Server-side Gemini key configured.")
                : new ProviderHealth(providerKey(), "UNCONFIGURED", "GEMINI_API_KEY is not set.");
    }

    @Override
    public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
        return CompletableFuture.supplyAsync(() -> {
            long start = System.currentTimeMillis();
            if (!isConfigured()) {
                return new ProviderResponse(providerKey(), request.modelCode(), "UNCONFIGURED",
                        null, "GEMINI_KEY_MISSING", "GEMINI_API_KEY is not configured.", 0, null, null);
            }
            try {
                Map<String, Object> body = new java.util.LinkedHashMap<>();
                body.put("contents", List.of(Map.of("parts", List.of(Map.of("text", request.prompt())))));
                if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
                    body.put("systemInstruction", Map.of("parts", List.of(Map.of("text", request.systemInstruction()))));
                }

                @SuppressWarnings("unchecked")
                Map<String, Object> resp = restClient.post()
                        .uri("/v1beta/models/{model}:generateContent", request.modelCode())
                        .header("x-goog-api-key", apiKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(body)
                        .retrieve()
                        .body(Map.class);

                String text = extractGeminiText(resp);
                if (text == null || text.isBlank()) {
                    return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                            null, "EMPTY_RESPONSE", "Gemini returned an empty response.",
                            System.currentTimeMillis() - start, null, null);
                }
                Integer inTok = extractNestedInt(resp, "usageMetadata", "promptTokenCount");
                Integer outTok = extractNestedInt(resp, "usageMetadata", "candidatesTokenCount");
                return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                        text.trim(), null, null, System.currentTimeMillis() - start, inTok, outTok);
            } catch (Exception ex) {
                return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                        null, "UPSTREAM_ERROR", "Gemini request failed.",
                        System.currentTimeMillis() - start, null, null);
            }
        });
    }

    @SuppressWarnings("unchecked")
    private String extractGeminiText(Map<String, Object> resp) {
        if (resp == null) return null;
        Object candidatesObj = resp.get("candidates");
        if (!(candidatesObj instanceof List<?> candidates) || candidates.isEmpty()) return null;
        if (!(candidates.get(0) instanceof Map<?, ?> first)) return null;
        Object contentObj = first.get("content");
        if (!(contentObj instanceof Map<?, ?> content)) return null;
        Object partsObj = content.get("parts");
        if (!(partsObj instanceof List<?> parts)) return null;
        List<String> texts = new ArrayList<>();
        for (Object part : parts) {
            if (part instanceof Map<?, ?> partMap && partMap.get("text") instanceof String t) {
                texts.add(t);
            }
        }
        return String.join("\n", texts);
    }

    private Integer extractNestedInt(Map<String, Object> resp, String parentKey, String key) {
        if (resp == null) return null;
        if (resp.get(parentKey) instanceof Map<?, ?> nested && nested.get(key) instanceof Number n) {
            return n.intValue();
        }
        return null;
    }
}
