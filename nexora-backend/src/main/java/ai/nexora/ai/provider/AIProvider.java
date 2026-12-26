package ai.nexora.ai.provider;

import java.util.List;
import java.util.concurrent.CompletableFuture;

public interface AIProvider {
    record ModelMetadata(String modelCode, String displayName, int contextWindow, List<String> capabilities) {}
    record ProviderRequest(String modelCode, String prompt, String systemInstruction, int timeoutSeconds) {}
    record ProviderResponse(
            String providerKey,
            String modelCode,
            String status,
            String text,
            String errorCode,
            String errorMessage,
            long latencyMs,
            Integer inputTokens,
            Integer outputTokens
    ) {}
    record ProviderHealth(String providerKey, String status, String detail) {}

    String providerKey();
    boolean isConfigured();
    List<ModelMetadata> listModels();
    ProviderHealth checkAvailability();
    CompletableFuture<ProviderResponse> generate(ProviderRequest request);
}
