package ai.nexora.ai.router;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.ModelMetadata;
import ai.nexora.ai.provider.AIProvider.ProviderHealth;
import ai.nexora.ai.provider.AIProvider.ProviderRequest;
import ai.nexora.ai.provider.AIProvider.ProviderResponse;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
public class ModelRouter {

    private static final int DAILY_LIMIT = 100;
    private final Map<String, AIProvider> providers;
    private final Map<String, AIProvider> providerByModel = new ConcurrentHashMap<>();
    private final Map<String, Integer> dailyUsageByUser = new ConcurrentHashMap<>();

    public ModelRouter(List<AIProvider> providerList) {
        this.providers = providerList.stream()
                .collect(Collectors.toMap(AIProvider::providerKey, Function.identity()));
        for (AIProvider provider : providerList) {
            for (ModelMetadata model : provider.listModels()) {
                providerByModel.put(model.modelCode(), provider);
            }
        }
    }

    public Collection<AIProvider> getProviders() {
        return providers.values();
    }

    public Optional<AIProvider> getProvider(String providerKey) {
        return Optional.ofNullable(providers.get(providerKey));
    }

    public Optional<AIProvider> findProviderForModel(String modelCode) {
        return Optional.ofNullable(providerByModel.get(modelCode));
    }

    public List<Map<String, Object>> getProviderHealthPayload() {
        List<Map<String, Object>> list = new ArrayList<>();
        for (AIProvider p : providers.values()) {
            ProviderHealth health = p.checkAvailability();
            boolean configured = p.isConfigured();
            List<Map<String, Object>> models = p.listModels().stream().map(m -> {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("id", m.modelCode());
                item.put("provider", p.providerKey());
                item.put("displayName", m.displayName());
                item.put("contextWindow", m.contextWindow());
                item.put("capabilities", m.capabilities());
                item.put("supportsStreaming", true);
                item.put("configured", configured);
                return item;
            }).toList();

            Map<String, Object> row = new LinkedHashMap<>();
            row.put("provider", health.providerKey());
            row.put("displayName", p.providerKey().substring(0, 1).toUpperCase() + p.providerKey().substring(1));
            row.put("status", health.status());
            row.put("detail", health.detail());
            row.put("models", models);
            list.add(row);
        }
        return list;
    }

    public List<String> selectModelsForTask(String taskCategory) {
        String normalized = taskCategory == null ? "general" : taskCategory.toLowerCase();
        List<String> priority = List.of(
                "gemini-3.5-flash-lite",
                "openai/gpt-oss-120b",
                "qwen/qwen3.8-27b",
                "openai/gpt-oss-20b",
                "openrouter/free"
        );
        List<String> configured = providers.values().stream()
                .filter(AIProvider::isConfigured)
                .flatMap(p -> p.listModels().stream())
                .filter(m -> m.capabilities().contains(normalized))
                .map(ModelMetadata::modelCode)
                .toList();

        List<String> picked = new ArrayList<>();
        for (String p : priority) {
            if (configured.contains(p) && picked.size() < 3) picked.add(p);
        }
        for (String id : configured) {
            if (!picked.contains(id) && picked.size() < 3) picked.add(id);
        }
        if (picked.isEmpty()) {
            return List.of("gemini-3.5-flash-lite", "openai/gpt-oss-120b");
        }
        return picked;
    }

    public int getDailyLimit() {
        return DAILY_LIMIT;
    }

    public int getDailyUsed(String userKey) {
        String bucket = java.time.LocalDate.now(java.time.ZoneOffset.UTC) + ":" + userKey;
        return dailyUsageByUser.getOrDefault(bucket, 0);
    }

    public int consumeQuota(String userKey, int count) {
        String bucket = java.time.LocalDate.now(java.time.ZoneOffset.UTC) + ":" + userKey;
        int current = dailyUsageByUser.getOrDefault(bucket, 0);
        if (current + count > DAILY_LIMIT) {
            throw new IllegalStateException("DAILY_QUOTA_EXCEEDED");
        }
        int next = current + count;
        dailyUsageByUser.put(bucket, next);
        return next;
    }

    public List<ProviderResponse> dispatchParallel(
            List<String> providerKeys,
            Map<String, String> modelByProvider,
            String prompt,
            int timeoutSeconds) {

        List<CompletableFuture<ProviderResponse>> futures = providerKeys.stream()
                .filter(providers::containsKey)
                .map(key -> {
                    AIProvider provider = providers.get(key);
                    String modelCode = modelByProvider.get(key);
                    return provider.generate(new ProviderRequest(modelCode, prompt, null, timeoutSeconds))
                            .orTimeout(timeoutSeconds, TimeUnit.SECONDS)
                            .exceptionally(ex -> new ProviderResponse(
                                    key, modelCode, "TIMEOUT", null, "TIMEOUT",
                                    "Provider timed out after " + timeoutSeconds + "s.",
                                    timeoutSeconds * 1000L, null, null
                            ));
                })
                .toList();

        return futures.stream().map(CompletableFuture::join).toList();
    }

    public List<CompletableFuture<ProviderResponse>> dispatchByModelIds(
            List<String> modelIds,
            String prompt,
            String systemInstruction,
            int timeoutSeconds) {

        return modelIds.stream()
                .filter(providerByModel::containsKey)
                .limit(4)
                .map(modelId -> {
                    AIProvider provider = providerByModel.get(modelId);
                    return provider.generate(new ProviderRequest(modelId, prompt, systemInstruction, timeoutSeconds))
                            .orTimeout(timeoutSeconds, TimeUnit.SECONDS)
                            .exceptionally(ex -> new ProviderResponse(
                                    provider.providerKey(), modelId, "TIMEOUT", null, "TIMEOUT",
                                    "Provider timed out after " + timeoutSeconds + "s.",
                                    timeoutSeconds * 1000L, null, null
                            ));
                })
                .toList();
    }
}
