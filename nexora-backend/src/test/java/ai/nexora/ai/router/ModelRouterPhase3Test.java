package ai.nexora.ai.router;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.provider.AIProvider.*;
import ai.nexora.ai.router.ModelRouter.RoutingCriteria;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.*;

class ModelRouterPhase3Test {

    static final class StubProvider implements AIProvider {
        private final String key;
        private final List<ModelMetadata> models;
        private final ProviderHealth health;
        private final boolean failRetryable;

        StubProvider(String key, List<ModelMetadata> models, ProviderHealth health, boolean failRetryable) {
            this.key = key;
            this.models = models;
            this.health = health;
            this.failRetryable = failRetryable;
        }

        @Override public String providerKey() { return key; }
        @Override public boolean isConfigured() { return true; }
        @Override public List<ModelMetadata> listModels() { return models; }
        @Override public ProviderHealth checkAvailability() { return health; }

        @Override
        public CompletableFuture<ProviderResponse> generate(ProviderRequest request) {
            if (failRetryable) {
                return CompletableFuture.completedFuture(new ProviderResponse(
                        key, request.modelCode(), "ERROR", null,
                        ProviderErrorCode.UPSTREAM_ERROR.name(), "temporary failure",
                        10L, null, null, true, null, false, false));
            }
            return CompletableFuture.completedFuture(new ProviderResponse(
                    key, request.modelCode(), "SUCCESS", "ok-from-" + key,
                    null, null, 10L, 2, 2));
        }

        @Override
        public CompletableFuture<ProviderResponse> stream(ProviderRequest request, Consumer<StreamEvent> listener) {
            if (failRetryable) {
                listener.accept(new StreamEvent.Error(key, request.modelCode(),
                        ProviderErrorCode.UPSTREAM_ERROR.name(), "down", true, ""));
                return generate(request);
            }
            listener.accept(new StreamEvent.Start(key, request.modelCode(), request.modelCode()));
            listener.accept(new StreamEvent.Delta(key, request.modelCode(), "chunk-1"));
            ProviderResponse done = new ProviderResponse(key, request.modelCode(), "SUCCESS", "chunk-1",
                    null, null, 15L, 2, 1);
            listener.accept(new StreamEvent.Done(key, request.modelCode(), done));
            return CompletableFuture.completedFuture(done);
        }
    }

    @Test
    void routesUpToEightDistinctModelFamiliesAndFiltersByVision() {
        List<String> tasks = List.of("general", "coding", "vision");
        StubProvider groq = new StubProvider("groq", List.of(
                new ModelMetadata("openai/gpt-oss-120b", "GPT-OSS 120B (Groq)", 128_000, tasks, false, true, true, "low", "gpt-oss-120b"),
                new ModelMetadata("llama-3.3-70b-versatile", "Llama 3.3 70B (Groq)", 128_000, tasks, false, true, true, "low", "llama-3.3-70b")
        ), new ProviderHealth("groq", "HEALTHY", "ok"), false);

        StubProvider cerebras = new StubProvider("cerebras", List.of(
                new ModelMetadata("gpt-oss-120b", "GPT-OSS 120B (Cerebras)", 128_000, tasks, false, true, true, "low", "gpt-oss-120b"),
                new ModelMetadata("qwen-3.8-27b", "Qwen 3.8 27B (Cerebras)", 128_000, tasks, false, true, true, "low", "qwen-3.8-27b")
        ), new ProviderHealth("cerebras", "HEALTHY", "ok"), false);

        StubProvider gemini = new StubProvider("gemini", List.of(
                new ModelMetadata("gemini-3.5-flash-lite", "Gemini Flash", 1_000_000, tasks, true, true, true, "low", "gemini-3.5-flash-lite")
        ), new ProviderHealth("gemini", "HEALTHY", "ok"), false);

        StubProvider anthropic = new StubProvider("anthropic", List.of(
                new ModelMetadata("claude-sonnet-5-6", "Claude Sonnet", 1_000_000, tasks, true, true, true, "medium", "claude-sonnet-5-6")
        ), new ProviderHealth("anthropic", "HEALTHY", "ok"), false);

        StubProvider broken = new StubProvider("openai", List.of(
                new ModelMetadata("gpt-6.2-sol", "GPT-6.2 Sol", 1_000_000, tasks, true, true, true, "medium", "gpt-6.2-sol")
        ), new ProviderHealth("openai", "UNAVAILABLE", "circuit open", CircuitState.OPEN, null, true, true), true);

        ModelRouter router = new ModelRouter(List.of(groq, cerebras, gemini, anthropic, broken), 8);

        List<String> visionOnly = router.selectModels(new RoutingCriteria("coding", true, 0, 8, List.of(), false));
        assertEquals(2, visionOnly.size(), "Must return only healthy vision-capable models.");
        assertTrue(visionOnly.contains("gemini-3.5-flash-lite"));
        assertTrue(visionOnly.contains("claude-sonnet-5-6"));

        List<String> top4 = router.selectModels(new RoutingCriteria("general", false, 0, 4, List.of(), false));
        long gptOssCount = top4.stream().filter(id -> id.contains("gpt-oss-120b")).count();
        assertEquals(1, gptOssCount, "Auto-routing should deduplicate underlying model families.");
    }

    @Test
    void fallsBackToHealthyProviderOnRetryableFailureDuringStream() {
        List<String> tasks = List.of("general");
        StubProvider failing = new StubProvider("primary", List.of(
                new ModelMetadata("m-fail", "Fail", 32_000, tasks)
        ), new ProviderHealth("primary", "HEALTHY", "ok"), true);
        StubProvider backup = new StubProvider("backup", List.of(
                new ModelMetadata("m-ok", "Backup", 32_000, tasks)
        ), new ProviderHealth("backup", "HEALTHY", "ok"), false);

        ModelRouter router = new ModelRouter(List.of(failing, backup), 8);
        List<StreamEvent> events = new CopyOnWriteArrayList<>();

        ProviderResponse res = router.streamByModelIds(
                List.of("m-fail"),
                new ProviderRequest("", "hello", null, 5),
                true,
                events::add
        ).get(0).join();

        assertEquals("SUCCESS", res.status());
        assertTrue(res.fallbackUsed());
        assertEquals("backup", res.providerKey());
        assertTrue(events.stream().anyMatch(e -> e instanceof StreamEvent.Delta));
    }
}
