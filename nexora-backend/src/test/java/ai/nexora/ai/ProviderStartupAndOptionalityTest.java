package ai.nexora.ai;

import ai.nexora.ai.provider.CerebrasProvider;
import ai.nexora.ai.provider.CloudflareWorkersAiProvider;
import ai.nexora.ai.provider.OllamaProvider;
import ai.nexora.ai.provider.ProviderReliabilityConfig;
import ai.nexora.ai.router.ModelRouter;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class ProviderStartupAndOptionalityTest {

    @Test
    void optionalProvidersStartCleanlyWithoutCredentialsAndOllamaIsDisabledByDefault() {
        ProviderReliabilityConfig cfg = ProviderReliabilityConfig.defaults();
        OllamaProvider ollama = new OllamaProvider(false, "http://localhost:11434", cfg);
        CerebrasProvider cerebras = new CerebrasProvider("", CerebrasProvider.DEFAULT_BASE_URL, cfg);
        CloudflareWorkersAiProvider cloudflare = new CloudflareWorkersAiProvider(
                "", "", CloudflareWorkersAiProvider.DEFAULT_BASE_URL, cfg);

        assertFalse(ollama.isConfigured(), "Ollama must stay disabled when OLLAMA_ENABLED=false.");
        assertFalse(ollama.isEnabled());
        assertEquals("UNCONFIGURED", ollama.checkAvailability().status());
        assertFalse(cerebras.isConfigured());
        assertEquals("UNCONFIGURED", cerebras.checkAvailability().status());
        assertFalse(cloudflare.isConfigured());
        assertEquals("UNCONFIGURED", cloudflare.checkAvailability().status());

        ModelRouter router = new ModelRouter(List.of(ollama, cerebras, cloudflare), 8);
        assertEquals(8, router.getMaxAgents());

        List<Map<String, Object>> payload = router.getProviderHealthPayload();
        Map<String, Object> ollamaRow = payload.stream()
                .filter(p -> "ollama".equals(p.get("provider")))
                .findFirst()
                .orElseThrow();

        assertEquals("UNCONFIGURED", ollamaRow.get("status"));
        assertEquals(false, ollamaRow.get("configured"));
        assertEquals(List.of(), ollamaRow.get("models"),
                "Disabled Ollama models must not be advertised as available.");
    }

    @Test
    void cerebrasAndCloudflareReportHealthyWhenCredentialsPresent() {
        ProviderReliabilityConfig cfg = ProviderReliabilityConfig.defaults();
        CerebrasProvider cerebras = new CerebrasProvider("test-cerebras-key", CerebrasProvider.DEFAULT_BASE_URL, cfg);
        CloudflareWorkersAiProvider cloudflare = new CloudflareWorkersAiProvider(
                "acc-123", "tok-123", CloudflareWorkersAiProvider.DEFAULT_BASE_URL, cfg);

        assertTrue(cerebras.isConfigured());
        assertEquals("HEALTHY", cerebras.checkAvailability().status());
        assertTrue(cloudflare.isConfigured());
        assertEquals("HEALTHY", cloudflare.checkAvailability().status());
    }
}
