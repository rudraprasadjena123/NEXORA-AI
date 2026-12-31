package ai.nexora.ai.provider;

import ai.nexora.ai.provider.AIProvider.CancellationToken;
import ai.nexora.ai.provider.AIProvider.ProviderRequest;
import ai.nexora.ai.provider.AIProvider.ProviderResponse;
import ai.nexora.ai.provider.AIProvider.StreamEvent;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Tests all 8 AI provider adapters against a local JDK HttpServer (zero external/paid API calls).
 */
class ProviderAdaptersMockHttpTest {

    private HttpServer server;
    private String baseUrl;
    private ProviderReliabilityConfig fastConfig;

    @BeforeEach
    void setUp() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();

        fastConfig = new ProviderReliabilityConfig();
        fastConfig.setConnectTimeoutSeconds(2);
        fastConfig.setReadTimeoutSeconds(2);
        fastConfig.setOverallTimeoutSeconds(3);
        fastConfig.setMaxRetries(1);
        fastConfig.setInitialBackoffMs(15L);
        fastConfig.setMaxBackoffMs(50L);
        fastConfig.setCircuitFailureThreshold(2);
        fastConfig.setCircuitOpenDurationSeconds(30);
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    @Test
    void geminiGenerateAndTrueSseStreaming() {
        server.createContext("/v1beta/models/gemini-4-hydrogen:generateContent", ex ->
                sendJson(ex, 200, """
                        {"candidates":[{"content":{"parts":[{"text":"Hello from Gemini"}]}}],
                         "usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3}}"""));
        server.createContext("/v1beta/models/gemini-4-hydrogen:streamGenerateContent", ex ->
                sendChunked(ex, "text/event-stream", List.of(
                        "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hel\"}]}}]}\n\n",
                        "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"lo\"}]}}],\"usageMetadata\":{\"promptTokenCount\":4,\"candidatesTokenCount\":2}}\n\n"
                )));

        GeminiProvider provider = new GeminiProvider("test-key", baseUrl, fastConfig);
        ProviderResponse gen = provider.generate(new ProviderRequest("gemini-4-hydrogen", "hi", null, 5)).join();
        assertEquals("SUCCESS", gen.status());
        assertEquals("Hello from Gemini", gen.text());
        assertEquals(5, gen.inputTokens());

        List<String> deltas = Collections.synchronizedList(new ArrayList<>());
        ProviderResponse stream = provider.stream(
                new ProviderRequest("gemini-4-hydrogen", "hi", null, 5), collectDeltas(deltas)).join();
        assertEquals("SUCCESS", stream.status());
        assertEquals("Hello", stream.text());
        assertEquals(List.of("Hel", "lo"), deltas);
    }

    @Test
    void openAiCompatibleProvidersGenerateAndStream() {
        server.createContext("/chat/completions", ex -> {
            String reqBody = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqBody.contains("\"stream\":true")) {
                sendChunked(ex, "text/event-stream", List.of(
                        "data: {\"choices\":[{\"delta\":{\"content\":\"Alpha \"}}]}\n\n",
                        "data: {\"choices\":[{\"delta\":{\"content\":\"Beta\"}}]}\n\n",
                        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":6,\"completion_tokens\":2}}\n\n",
                        "data: [DONE]\n\n"
                ));
            } else {
                sendJson(ex, 200, """
                        {"choices":[{"message":{"content":"Sync OK"}}],
                         "usage":{"prompt_tokens":3,"completion_tokens":2}}""");
            }
        });

        List<AIProvider> adapters = List.of(
                new OpenAiProvider("sk-test", baseUrl, fastConfig),
                new GroqProvider("gsk-test", baseUrl, fastConfig),
                new OpenRouterProvider("or-test", baseUrl, fastConfig),
                new CerebrasProvider("cb-test", baseUrl, fastConfig)
        );
        List<String> models = List.of("gpt-6.2-sol", "openai/gpt-oss-120b", "openrouter/free", "llama-3.3-70b");

        for (int i = 0; i < adapters.size(); i++) {
            AIProvider p = adapters.get(i);
            String m = models.get(i);

            ProviderResponse gen = p.generate(new ProviderRequest(m, "hi", null, 5)).join();
            assertEquals("SUCCESS", gen.status(), p.providerKey() + " generate failed");
            assertEquals("Sync OK", gen.text());

            List<String> deltas = Collections.synchronizedList(new ArrayList<>());
            ProviderResponse stream = p.stream(new ProviderRequest(m, "hi", null, 5), collectDeltas(deltas)).join();
            assertEquals("SUCCESS", stream.status(), p.providerKey() + " stream failed");
            assertEquals("Alpha Beta", stream.text());
            assertEquals(List.of("Alpha ", "Beta"), deltas);
        }
    }

    @Test
    void anthropicGenerateAndSseLifecycle() {
        server.createContext("/messages", ex -> {
            String reqBody = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqBody.contains("\"stream\":true")) {
                sendChunked(ex, "text/event-stream", List.of(
                        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":7}}}\n\n",
                        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hi \"}}\n\n",
                        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Claude\"}}\n\n",
                        "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":2}}\n\n",
                        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                ));
            } else {
                sendJson(ex, 200, """
                        {"content":[{"type":"text","text":"Anthropic OK"}],
                         "usage":{"input_tokens":4,"output_tokens":2}}""");
            }
        });

        AnthropicProvider p = new AnthropicProvider("ant-key", baseUrl, fastConfig);
        ProviderResponse gen = p.generate(new ProviderRequest("claude-sonnet-5-6", "hi", null, 5)).join();
        assertEquals("SUCCESS", gen.status());
        assertEquals("Anthropic OK", gen.text());

        List<String> deltas = Collections.synchronizedList(new ArrayList<>());
        ProviderResponse stream = p.stream(
                new ProviderRequest("claude-sonnet-5-6", "hi", null, 5), collectDeltas(deltas)).join();
        assertEquals("SUCCESS", stream.status());
        assertEquals("Hi Claude", stream.text());
        assertEquals(7, stream.inputTokens());
        assertEquals(2, stream.outputTokens());
    }

    @Test
    void cloudflareAndOllamaGenerateAndStream() {
        server.createContext("/accounts/acc1/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast", ex -> {
            String reqBody = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqBody.contains("\"stream\":true")) {
                sendChunked(ex, "text/event-stream", List.of(
                        "data: {\"response\":\"Edge \"}\n\n",
                        "data: {\"response\":\"AI\"}\n\n",
                        "data: [DONE]\n\n"
                ));
            } else {
                sendJson(ex, 200, "{\"result\":{\"response\":\"Cloudflare OK\"}}");
            }
        });
        server.createContext("/api/tags", ex -> sendJson(ex, 200, "{\"models\":[]}"));
        server.createContext("/api/chat", ex -> {
            String reqBody = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqBody.contains("\"stream\":true")) {
                sendChunked(ex, "application/x-ndjson", List.of(
                        "{\"message\":{\"content\":\"Loc\"},\"done\":false}\n",
                        "{\"message\":{\"content\":\"al\"},\"done\":true,\"prompt_eval_count\":3,\"eval_count\":2}\n"
                ));
            } else {
                sendJson(ex, 200, "{\"message\":{\"content\":\"Ollama OK\"},\"prompt_eval_count\":2,\"eval_count\":2}");
            }
        });

        CloudflareWorkersAiProvider cf = new CloudflareWorkersAiProvider("acc1", "tok1", baseUrl, fastConfig);
        assertEquals("Cloudflare OK",
                cf.generate(new ProviderRequest("@cf/meta/llama-3.3-70b-instruct-fp8-fast", "hi", null, 5)).join().text());
        List<String> cfDeltas = Collections.synchronizedList(new ArrayList<>());
        assertEquals("Edge AI",
                cf.stream(new ProviderRequest("@cf/meta/llama-3.3-70b-instruct-fp8-fast", "hi", null, 5), collectDeltas(cfDeltas)).join().text());

        OllamaProvider ollama = new OllamaProvider(true, baseUrl, fastConfig);
        assertEquals("HEALTHY", ollama.checkAvailability().status());
        assertEquals("Ollama OK", ollama.generate(new ProviderRequest("llama3.2:latest", "hi", null, 5)).join().text());
        List<String> olDeltas = Collections.synchronizedList(new ArrayList<>());
        assertEquals("Local", ollama.stream(new ProviderRequest("llama3.2:latest", "hi", null, 5), collectDeltas(olDeltas)).join().text());
    }

    @Test
    void handlesInvalidApiKeyWithoutRetrying() {
        AtomicInteger calls = new AtomicInteger();
        server.createContext("/chat/completions", ex -> {
            calls.incrementAndGet();
            sendJson(ex, 401, "{\"error\":\"invalid key\"}");
        });

        OpenAiProvider p = new OpenAiProvider("bad-key", baseUrl, fastConfig);
        ProviderResponse r = p.generate(new ProviderRequest("gpt-6.2-sol", "hi", null, 5)).join();

        assertEquals("ERROR", r.status());
        assertEquals("AUTH_FAILED", r.errorCode());
        assertFalse(r.retryable());
        assertEquals(1, calls.get(), "401 must NOT be retried.");
    }

    @Test
    void retriesRateLimitAndRecovers() {
        AtomicInteger calls = new AtomicInteger();
        server.createContext("/chat/completions", ex -> {
            if (calls.incrementAndGet() == 1) {
                ex.getResponseHeaders().add("Retry-After", "0");
                sendJson(ex, 429, "{\"error\":\"rate limit\"}");
            } else {
                sendJson(ex, 200, "{\"choices\":[{\"message\":{\"content\":\"Recovered\"}}]}");
            }
        });

        GroqProvider p = new GroqProvider("gsk-key", baseUrl, fastConfig);
        ProviderResponse r = p.generate(new ProviderRequest("openai/gpt-oss-120b", "hi", null, 5)).join();

        assertEquals("SUCCESS", r.status());
        assertEquals("Recovered", r.text());
        assertEquals(2, calls.get());
    }

    @Test
    void mapsMalformedAndEmptyResponsesWithoutRetrying() {
        server.createContext("/chat/completions", ex -> {
            String reqBody = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqBody.contains("malformed")) {
                sendJson(ex, 200, "{not-valid-json");
            } else {
                sendJson(ex, 200, "{\"choices\":[{\"message\":{\"content\":\"\"}}]}");
            }
        });

        OpenAiProvider p = new OpenAiProvider("sk-key", baseUrl, fastConfig);
        assertEquals("MALFORMED_RESPONSE",
                p.generate(new ProviderRequest("gpt-6.2-sol", "malformed", null, 5)).join().errorCode());
        assertEquals("EMPTY_RESPONSE",
                p.generate(new ProviderRequest("gpt-6.2-sol", "empty", null, 5)).join().errorCode());
    }

    @Test
    void handlesTimeoutAndMidStreamFailureAndCancellation() {
        server.createContext("/chat/completions", ex -> {
            String reqBody = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            if (reqBody.contains("slow")) {
                try { Thread.sleep(2500); } catch (InterruptedException ignored) {}
                sendJson(ex, 200, "{\"choices\":[{\"message\":{\"content\":\"too late\"}}]}");
            } else if (reqBody.contains("partial-boom")) {
                sendChunked(ex, "text/event-stream", List.of(
                        "data: {\"choices\":[{\"delta\":{\"content\":\"Partial \"}}]}\n\n",
                        "data: {broken-json\n\n"
                ));
            }
        });

        ProviderReliabilityConfig tight = new ProviderReliabilityConfig();
        tight.setMaxRetries(0);
        tight.setOverallTimeoutSeconds(1);
        OpenAiProvider p = new OpenAiProvider("sk-key", baseUrl, tight);

        ProviderResponse timeout = p.generate(new ProviderRequest("gpt-6.2-sol", "slow", null, 1)).join();
        assertEquals("TIMEOUT", timeout.status());

        List<String> partialDeltas = Collections.synchronizedList(new ArrayList<>());
        ProviderResponse partial = p.stream(
                new ProviderRequest("gpt-6.2-sol", "partial-boom", null, 3), collectDeltas(partialDeltas)).join();
        assertEquals("PARTIAL", partial.status());
        assertTrue(partial.partialResponse());
        assertEquals("Partial ", partial.text());

        CancellationToken preCancelled = new CancellationToken();
        preCancelled.cancel();
        ProviderResponse cancelled = p.stream(
                new ProviderRequest("gpt-6.2-sol", "hi", null, 3, null, null, false, preCancelled),
                e -> {}).join();
        assertEquals("CANCELLED", cancelled.status());
    }

    private Consumer<StreamEvent> collectDeltas(List<String> deltas) {
        return event -> {
            if (event instanceof StreamEvent.Delta d) {
                deltas.add(d.chunk());
            }
        };
    }

    private void sendJson(HttpExchange ex, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }

    private void sendChunked(HttpExchange ex, String contentType, List<String> chunks) throws IOException {
        ex.getResponseHeaders().set("Content-Type", contentType);
        ex.sendResponseHeaders(200, 0);
        try (OutputStream os = ex.getResponseBody()) {
            for (String chunk : chunks) {
                os.write(chunk.getBytes(StandardCharsets.UTF_8));
                os.flush();
            }
        }
    }
}
