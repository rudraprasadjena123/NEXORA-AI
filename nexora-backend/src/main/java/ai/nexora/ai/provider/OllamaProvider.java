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
public class OllamaProvider implements AIProvider {

    private final String baseUrl;
    private final RestClient restClient;

    public OllamaProvider(@Value("${nexora.ai.ollama-base-url:}") String baseUrl) {
        String normalized = "";
        if (baseUrl != null && !baseUrl.isBlank()) {
            try {
                java.net.URI uri = java.net.URI.create(baseUrl.trim());
                if ("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme())) {
                    normalized = baseUrl.trim().replaceAll("/+$", "");
                }
            } catch (IllegalArgumentException ignored) {
                normalized = "";
            }
        }
        this.baseUrl = normalized;
        this.restClient = this.baseUrl.isEmpty() ? null : RestClient.builder().baseUrl(this.baseUrl).build();
    }

    @Override
    public String providerKey() { return "ollama"; }

    @Override
    public boolean isConfigured() { return restClient != null; }

    @Override
    public List<ModelMetadata> listModels() {
        List<String> allTasks = List.of("general", "coding", "education", "writing", "summarization", "reasoning");
        return List.of(
                new ModelMetadata("llama3.2:latest", "Llama 3.2 (Local)", 32_768, allTasks),
                new ModelMetadata("qwen2.5:7b", "Qwen 2.5 7B (Local)", 32_768, allTasks),
                new ModelMetadata("deepseek-r1:8b", "DeepSeek R1 8B (Local)", 32_768, allTasks),
                new ModelMetadata("mistral:latest", "Mistral 7B (Local)", 32_768, allTasks)
        );
    }

    @Override
    public ProviderHealth checkAvailability() {
        if (restClient == null) {
            return new ProviderHealth(providerKey(), "UNCONFIGURED", "OLLAMA_BASE_URL is not configured.");
        }
        try {
            restClient.get().uri("/api/tags").retrieve().toBodilessEntity();
            return new ProviderHealth(providerKey(), "HEALTHY", "Local Ollama daemon reachable.");
        } catch (Exception ex) {
            return new ProviderHealth(providerKey(), "UNAVAILABLE", "Local Ollama daemon is not reachable.");
        }
    }

    @Override
    public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
        if (restClient == null) {
            return CompletableFuture.completedFuture(new ProviderResponse(
                    providerKey(), request.modelCode(), "UNCONFIGURED",
                    null, "OLLAMA_NOT_CONFIGURED", "OLLAMA_BASE_URL is not configured.",
                    0L, null, null));
        }
        return CompletableFuture.supplyAsync(() -> {
            long start = System.currentTimeMillis();
            try {
                List<Map<String, String>> messages = new ArrayList<>();
                if (request.systemInstruction() != null && !request.systemInstruction().isBlank()) {
                    messages.add(Map.of("role", "system", "content", request.systemInstruction()));
                }
                messages.add(Map.of("role", "user", "content", request.prompt()));

                @SuppressWarnings("unchecked")
                Map<String, Object> resp = restClient.post()
                        .uri("/api/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of(
                                "model", request.modelCode(),
                                "stream", false,
                                "messages", messages
                        ))
                        .retrieve()
                        .body(Map.class);

                String text = resp != null && resp.get("message") instanceof Map<?, ?> msg && msg.get("content") instanceof String s
                        ? s.trim()
                        : null;
                if (text == null || text.isEmpty()) {
                    return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                            null, "EMPTY_RESPONSE", "Ollama returned an empty response.",
                            System.currentTimeMillis() - start, null, null);
                }
                Integer inTok = resp.get("prompt_eval_count") instanceof Number n ? n.intValue() : null;
                Integer outTok = resp.get("eval_count") instanceof Number n ? n.intValue() : null;
                return new ProviderResponse(providerKey(), request.modelCode(), "SUCCESS",
                        text, null, null, System.currentTimeMillis() - start, inTok, outTok);
            } catch (Exception ex) {
                return new ProviderResponse(providerKey(), request.modelCode(), "ERROR",
                        null, "OLLAMA_UNREACHABLE", "Could not reach local Ollama endpoint.",
                        System.currentTimeMillis() - start, null, null);
            }
        });
    }
}
