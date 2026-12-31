package ai.nexora.ai.router;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.*;
import ai.nexora.ai.provider.ProviderReliabilityConfig;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Multi-agent AI router supporting 1–8 agents (configurable via `nexora.ai.max-agents`).
 * Ranks models using task suitability, vision capability, context window, provider health/circuit state,
 * rolling latency EMA, availability, relative cost tier, and user selection.
 * Deduplicates by `underlyingFamily` during auto-routing and supports automatic fallback.
 */
@Service
public class ModelRouter {

    public record RoutingCriteria(
            String taskCategory,
            boolean requireVision,
            int minContextWindow,
            int desiredAgents,
            List<String> userSelectedModelIds,
            boolean preferLowCost
    ) {
        public static RoutingCriteria simple(String taskCategory, int desiredAgents) {
            return new RoutingCriteria(taskCategory, false, 0, desiredAgents, List.of(), false);
        }
    }

    private record ScoredCandidate(
            AIProvider provider,
            ModelMetadata model,
            ProviderHealth health,
            double score
    ) {}

    private final Map<String, AIProvider> providers;
    private final Map<String, AIProvider> providerByModel = new ConcurrentHashMap<>();
    private final Map<String, ModelMetadata> metadataByModel = new ConcurrentHashMap<>();
    private final int maxAgents;
    private final Semaphore totalConcurrencyGate;
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

    @Autowired
    public ModelRouter(
            List<AIProvider> providerList,
            @Value("${nexora.ai.max-agents:8}") int maxAgents,
            ProviderReliabilityConfig reliability) {
        this.maxAgents = Math.min(12, Math.max(1, maxAgents));
        int totalCap = reliability == null ? 16 : Math.max(this.maxAgents, reliability.getMaxConcurrentTotal());
        this.totalConcurrencyGate = new Semaphore(totalCap, true);
        this.providers = providerList.stream()
                .collect(Collectors.toMap(
                        AIProvider::providerKey,
                        Function.identity(),
                        (a, b) -> a,
                        LinkedHashMap::new));
        for (AIProvider provider : providerList) {
            for (ModelMetadata model : provider.listModels()) {
                providerByModel.put(model.modelCode(), provider);
                metadataByModel.put(model.modelCode(), model);
            }
        }
    }

    /** Convenience constructor for unit tests. */
    public ModelRouter(List<AIProvider> providerList, int maxAgents) {
        this(providerList, maxAgents, ProviderReliabilityConfig.defaults());
    }

    @PreDestroy
    public void shutdown() {
        executor.shutdownNow();
    }

    public int getMaxAgents() {
        return maxAgents;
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

    public Optional<ModelMetadata> findModelMetadata(String modelCode) {
        return Optional.ofNullable(metadataByModel.get(modelCode));
    }

    public List<Map<String, Object>> getProviderHealthPayload() {
        List<Map<String, Object>> list = new ArrayList<>();
        for (AIProvider p : providers.values()) {
            ProviderHealth health = p.checkAvailability();
            boolean configured = p.isConfigured() && p.isEnabled();

            Map<String, Object> row = new LinkedHashMap<>();
            row.put("provider", health.providerKey());
            row.put("displayName", "ollama".equals(p.providerKey()) && !configured
                    ? "Ollama (Local, Optional)"
                    : p.providerKey().substring(0, 1).toUpperCase(Locale.ROOT) + p.providerKey().substring(1));
            row.put("status", health.status());
            row.put("detail", health.detail());
            row.put("configured", configured);
            row.put("circuitState", health.circuitState().name());
            if (health.avgLatencyMs() != null) {
                row.put("avgLatencyMs", Math.round(health.avgLatencyMs()));
            }

            if ("ollama".equals(p.providerKey()) && !configured) {
                row.put("models", List.of());
            } else {
                List<Map<String, Object>> models = p.listModels().stream().map(m -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", m.modelCode());
                    item.put("provider", p.providerKey());
                    item.put("displayName", m.displayName());
                    item.put("contextWindow", m.contextWindow());
                    item.put("capabilities", m.capabilities());
                    item.put("supportsVision", m.supportsVision());
                    item.put("supportsStreaming", m.supportsStreaming());
                    item.put("judgeEligible", m.judgeEligible());
                    item.put("relativeCostTier", m.relativeCostTier());
                    item.put("underlyingFamily", m.underlyingFamily());
                    item.put("configured", configured);
                    return item;
                }).toList();
                row.put("models", models);
            }
            list.add(row);
        }
        return list;
    }

    public List<String> selectModelsForTask(String taskCategory) {
        return selectModels(RoutingCriteria.simple(taskCategory, Math.min(3, maxAgents)));
    }

    /**
     * Selects 1–maxAgents models ranked by capability, vision, context window, health,
     * latency, cost tier, and user selection — deduplicating underlying model families during auto-routing.
     */
    public List<String> selectModels(RoutingCriteria criteria) {
        int desired = Math.min(maxAgents, Math.max(1, criteria.desiredAgents()));
        String task = criteria.taskCategory() == null ? "general" : criteria.taskCategory().toLowerCase(Locale.ROOT);

        // Respect explicit user-selected models first (filtered to configured + enabled)
        if (criteria.userSelectedModelIds() != null && !criteria.userSelectedModelIds().isEmpty()) {
            return criteria.userSelectedModelIds().stream()
                    .distinct()
                    .filter(id -> {
                        AIProvider p = providerByModel.get(id);
                        return p != null && p.isConfigured() && p.isEnabled();
                    })
                    .filter(id -> !criteria.requireVision()
                            || (metadataByModel.get(id) != null && metadataByModel.get(id).supportsVision()))
                    .limit(desired)
                    .toList();
        }

        List<ScoredCandidate> scored = new ArrayList<>();
        for (AIProvider provider : providers.values()) {
            if (!provider.isConfigured() || !provider.isEnabled()) {
                continue;
            }
            ProviderHealth health = provider.checkAvailability();
            if ("UNAVAILABLE".equals(health.status()) || health.circuitState() == CircuitState.OPEN) {
                continue;
            }
            for (ModelMetadata model : provider.listModels()) {
                if (criteria.requireVision() && !model.supportsVision()) {
                    continue;
                }
                if (criteria.minContextWindow() > 0 && model.contextWindow() < criteria.minContextWindow()) {
                    continue;
                }
                double score = scoreCandidate(model, health, task, criteria.preferLowCost());
                scored.add(new ScoredCandidate(provider, model, health, score));
            }
        }

        scored.sort(Comparator.comparingDouble(ScoredCandidate::score).reversed());

        // Deduplicate by underlyingFamily first for genuine multi-model diversity
        List<String> picked = new ArrayList<>();
        Set<String> usedFamilies = new HashSet<>();
        for (ScoredCandidate sc : scored) {
            if (picked.size() >= desired) break;
            String family = sc.model().underlyingFamily() == null ? sc.model().modelCode() : sc.model().underlyingFamily();
            if (usedFamilies.add(family)) {
                picked.add(sc.model().modelCode());
            }
        }
        // Only fill remaining slots with same-family alternatives if we couldn't reach desired count
        if (picked.size() < desired) {
            for (ScoredCandidate sc : scored) {
                if (picked.size() >= desired) break;
                if (!picked.contains(sc.model().modelCode())) {
                    picked.add(sc.model().modelCode());
                }
            }
        }
        return picked;
    }

    public Optional<String> findFallbackModel(String failedModelCode, Set<String> excludedModels, RoutingCriteria criteria) {
        String task = criteria == null || criteria.taskCategory() == null
                ? "general" : criteria.taskCategory().toLowerCase(Locale.ROOT);
        boolean needVision = criteria != null && criteria.requireVision();
        AIProvider failedProvider = providerByModel.get(failedModelCode);
        String failedProviderKey = failedProvider == null ? "" : failedProvider.providerKey();

        List<ScoredCandidate> candidates = new ArrayList<>();
        for (AIProvider provider : providers.values()) {
            if (!provider.isConfigured() || !provider.isEnabled()) continue;
            ProviderHealth health = provider.checkAvailability();
            if ("UNAVAILABLE".equals(health.status()) || health.circuitState() == CircuitState.OPEN) continue;

            for (ModelMetadata model : provider.listModels()) {
                if (model.modelCode().equals(failedModelCode) || excludedModels.contains(model.modelCode())) {
                    continue;
                }
                if (needVision && !model.supportsVision()) continue;
                double score = scoreCandidate(model, health, task, criteria != null && criteria.preferLowCost());
                // Strongly prefer a different provider when falling back from a failing provider
                if (!provider.providerKey().equals(failedProviderKey)) {
                    score += 25.0;
                }
                candidates.add(new ScoredCandidate(provider, model, health, score));
            }
        }
        return candidates.stream()
                .max(Comparator.comparingDouble(ScoredCandidate::score))
                .map(c -> c.model().modelCode());
    }

    public CompletableFuture<ProviderResponse> generateWithFallback(
            String primaryModelCode,
            ProviderRequest request,
            Set<String> alreadySelectedModels,
            RoutingCriteria criteria,
            boolean enableFallback) {
        AIProvider primary = providerByModel.get(primaryModelCode);
        if (primary == null) {
            return CompletableFuture.completedFuture(new ProviderResponse(
                    "unknown", primaryModelCode, "ERROR", null,
                    ProviderErrorCode.UNSUPPORTED_MODEL.name(), "Model is not registered.",
                    0L, null, null, false, null, false, false));
        }

        return primary.generate(request).thenCompose(first -> {
            if ("SUCCESS".equals(first.status()) || !enableFallback || !first.retryable()
                    || request.effectiveCancellation().isCancelled()) {
                return CompletableFuture.completedFuture(first);
            }
            Set<String> excluded = new HashSet<>(alreadySelectedModels);
            excluded.add(primaryModelCode);
            Optional<String> fbOpt = findFallbackModel(primaryModelCode, excluded, criteria);
            if (fbOpt.isEmpty()) {
                return CompletableFuture.completedFuture(first);
            }
            String fbModel = fbOpt.get();
            AIProvider fbProvider = providerByModel.get(fbModel);
            ProviderRequest fbReq = new ProviderRequest(
                    fbModel, request.prompt(), request.systemInstruction(), request.timeoutSeconds(),
                    request.maxOutputTokens(), request.temperature(), request.requireVision(), request.cancellation());
            return fbProvider.generate(fbReq).thenApply(r -> r.withFallbackUsed(true));
        });
    }

    public List<CompletableFuture<ProviderResponse>> dispatchByModelIds(
            List<String> modelIds,
            String prompt,
            String systemInstruction,
            int timeoutSeconds) {
        return dispatchByModelIds(modelIds, prompt, systemInstruction, timeoutSeconds, false, CancellationToken.none());
    }

    public List<CompletableFuture<ProviderResponse>> dispatchByModelIds(
            List<String> modelIds,
            String prompt,
            String systemInstruction,
            int timeoutSeconds,
            boolean enableFallback,
            CancellationToken cancellation) {

        List<String> bounded = modelIds.stream()
                .distinct()
                .filter(providerByModel::containsKey)
                .filter(id -> {
                    AIProvider p = providerByModel.get(id);
                    return p.isConfigured() && p.isEnabled();
                })
                .limit(maxAgents)
                .toList();
        Set<String> selectedSet = new HashSet<>(bounded);
        RoutingCriteria criteria = RoutingCriteria.simple("general", bounded.size());

        return bounded.stream()
                .map(modelId -> CompletableFuture.supplyAsync(() -> {
                    if (!acquireTotalSlot()) {
                        return new ProviderResponse(providerByModel.get(modelId).providerKey(), modelId,
                                "RATE_LIMITED", null, ProviderErrorCode.CONCURRENCY_LIMIT.name(),
                                "Global AI concurrency limit reached.", 0L, null, null, true, null, false, false);
                    }
                    try {
                        ProviderRequest req = new ProviderRequest(
                                modelId, prompt, systemInstruction, timeoutSeconds, null, null, false, cancellation);
                        return generateWithFallback(modelId, req, selectedSet, criteria, enableFallback).join();
                    } finally {
                        totalConcurrencyGate.release();
                    }
                }, executor))
                .toList();
    }

    /**
     * Runs up to `maxAgents` concurrent upstream token streams, forwarding every token delta
     * immediately through `listener`. Supports client cancellation and automatic pre-token fallback.
     */
    public List<CompletableFuture<ProviderResponse>> streamByModelIds(
            List<String> modelIds,
            ProviderRequest templateRequest,
            boolean enableFallback,
            Consumer<StreamEvent> listener) {

        List<String> bounded = modelIds.stream()
                .distinct()
                .filter(providerByModel::containsKey)
                .filter(id -> {
                    AIProvider p = providerByModel.get(id);
                    return p.isConfigured() && p.isEnabled();
                })
                .limit(maxAgents)
                .toList();
        Set<String> selectedSet = new HashSet<>(bounded);
        RoutingCriteria criteria = new RoutingCriteria(
                "general", templateRequest.requireVision(), 0, bounded.size(), List.of(), false);
        CancellationToken cancel = templateRequest.effectiveCancellation();

        return bounded.stream()
                .map(modelId -> CompletableFuture.supplyAsync(() -> {
                    AIProvider primary = providerByModel.get(modelId);
                    if (!acquireTotalSlot()) {
                        ProviderResponse limited = new ProviderResponse(primary.providerKey(), modelId,
                                "RATE_LIMITED", null, ProviderErrorCode.CONCURRENCY_LIMIT.name(),
                                "Global AI concurrency limit reached.", 0L, null, null, true, null, false, false);
                        listener.accept(new StreamEvent.Error(primary.providerKey(), modelId,
                                limited.errorCode(), limited.errorMessage(), true, ""));
                        return limited;
                    }
                    try {
                        ProviderRequest req = new ProviderRequest(
                                modelId, templateRequest.prompt(), templateRequest.systemInstruction(),
                                templateRequest.timeoutSeconds(), templateRequest.maxOutputTokens(),
                                templateRequest.temperature(), templateRequest.requireVision(), cancel);
                        ProviderResponse first = primary.stream(req, listener).join();
                        if ("SUCCESS".equals(first.status()) || first.partialResponse()
                                || !enableFallback || !first.retryable() || cancel.isCancelled()) {
                            return first;
                        }
                        Optional<String> fbOpt = findFallbackModel(modelId, selectedSet, criteria);
                        if (fbOpt.isEmpty()) {
                            return first;
                        }
                        String fbModel = fbOpt.get();
                        AIProvider fbProvider = providerByModel.get(fbModel);
                        ProviderRequest fbReq = new ProviderRequest(
                                fbModel, templateRequest.prompt(), templateRequest.systemInstruction(),
                                templateRequest.timeoutSeconds(), templateRequest.maxOutputTokens(),
                                templateRequest.temperature(), templateRequest.requireVision(), cancel);
                        return fbProvider.stream(fbReq, listener).join().withFallbackUsed(true);
                    } finally {
                        totalConcurrencyGate.release();
                    }
                }, executor))
                .toList();
    }

    private boolean acquireTotalSlot() {
        try {
            return totalConcurrencyGate.tryAcquire(250, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private double scoreCandidate(ModelMetadata model, ProviderHealth health, String task, boolean preferLowCost) {
        double score = 0.0;
        if (model.capabilities().contains(task)) {
            score += 40.0;
        }
        if ("HEALTHY".equals(health.status())) {
            score += 20.0;
        } else if ("DEGRADED".equals(health.status())) {
            score += 5.0;
        }
        // Context window bonus (bounded)
        score += Math.min(10.0, model.contextWindow() / 100_000.0);
        // Latency bonus (faster EMA scores higher)
        if (health.avgLatencyMs() != null) {
            score += Math.max(0.0, 15.0 - (health.avgLatencyMs() / 1000.0));
        } else {
            score += 7.5;
        }
        // Cost tier adjustment
        String tier = model.relativeCostTier() == null ? "unknown" : model.relativeCostTier().toLowerCase(Locale.ROOT);
        if (preferLowCost) {
            score += switch (tier) {
                case "free", "local" -> 20.0;
                case "low" -> 12.0;
                case "medium" -> 4.0;
                default -> 0.0;
            };
        } else if ("free".equals(tier) || "low".equals(tier)) {
            score += 4.0;
        }
        return score;
    }
}
