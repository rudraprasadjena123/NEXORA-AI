package ai.nexora.controller;

import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@RestController
@RequestMapping("/api/v1/arena")
public class ArenaController {

    private final ModelRouter modelRouter;
    private final ExecutorService streamExecutor = Executors.newVirtualThreadPerTaskExecutor();

    public ArenaController(ModelRouter modelRouter) {
        this.modelRouter = modelRouter;
    }

    public record ArenaRequest(
            String prompt,
            String taskCategory,
            List<String> modelIds,
            Boolean autoRoute,
            String idempotencyKey
    ) {}

    @PostMapping("/ask")
    public ResponseEntity<Map<String, Object>> ask(@RequestBody ArenaRequest req, Authentication auth) {
        String prompt = req.prompt() == null ? "" : req.prompt().trim();
        if (prompt.isEmpty() || prompt.length() > 8000) {
            return ResponseEntity.badRequest().body(Map.of("error", "Prompt must be between 1 and 8,000 characters."));
        }
        String task = (req.taskCategory() == null || req.taskCategory().isBlank()) ? "general" : req.taskCategory();
        List<String> targets = Boolean.TRUE.equals(req.autoRoute()) || req.modelIds() == null || req.modelIds().isEmpty()
                ? modelRouter.selectModelsForTask(task)
                : req.modelIds().stream().filter(id -> modelRouter.findProviderForModel(id).isPresent()).limit(4).toList();

        if (targets.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Select at least one supported AI model."));
        }

        String userKey = auth != null ? auth.getName() : "anonymous";
        int dailyUsed;
        try {
            dailyUsed = modelRouter.consumeQuota(userKey, targets.size());
        } catch (IllegalStateException ex) {
            return ResponseEntity.status(429).body(Map.of("error", "Daily request quota reached."));
        }

        List<CompletableFuture<AIProvider.ProviderResponse>> futures =
                modelRouter.dispatchByModelIds(targets, prompt, null, 60);
        List<Map<String, Object>> responses = futures.stream()
                .map(CompletableFuture::join)
                .map(this::toFrontendResponse)
                .toList();

        boolean partialFailure = responses.stream().anyMatch(r -> !"SUCCESS".equals(r.get("status")));
        return ResponseEntity.ok(Map.of(
                "taskCategory", task,
                "routedModels", targets,
                "responses", responses,
                "partialFailure", partialFailure,
                "dailyUsed", dailyUsed,
                "dailyLimit", modelRouter.getDailyLimit()
        ));
    }

    @PostMapping(path = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(@RequestBody ArenaRequest req, Authentication auth) {
        SseEmitter emitter = new SseEmitter(120_000L);
        String prompt = req.prompt() == null ? "" : req.prompt().trim();
        String userKey = auth != null ? auth.getName() : "anonymous";

        streamExecutor.submit(() -> {
            try {
                if (prompt.isEmpty() || prompt.length() > 8000) {
                    sendSafe(emitter, Map.of("type", "error", "error", "Prompt must be between 1 and 8,000 characters."));
                    emitter.complete();
                    return;
                }
                String task = (req.taskCategory() == null || req.taskCategory().isBlank()) ? "general" : req.taskCategory();
                List<String> targets = Boolean.TRUE.equals(req.autoRoute()) || req.modelIds() == null || req.modelIds().isEmpty()
                        ? modelRouter.selectModelsForTask(task)
                        : req.modelIds().stream().filter(id -> modelRouter.findProviderForModel(id).isPresent()).limit(4).toList();

                int dailyUsed = modelRouter.consumeQuota(userKey, targets.size());
                sendSafe(emitter, Map.of(
                        "type", "meta",
                        "taskCategory", task,
                        "routedModels", targets,
                        "dailyUsed", dailyUsed,
                        "dailyLimit", modelRouter.getDailyLimit()
                ));

                List<Map<String, Object>> completed = Collections.synchronizedList(new ArrayList<>());
                List<CompletableFuture<Void>> tasks = targets.stream().map(modelId ->
                        CompletableFuture.runAsync(() -> {
                            AIProvider provider = modelRouter.findProviderForModel(modelId).orElseThrow();
                            sendSafe(emitter, Map.of(
                                    "type", "model.start",
                                    "modelId", modelId,
                                    "provider", provider.providerKey(),
                                    "modelDisplayName", resolveDisplayName(provider, modelId)
                            ));
                            AIProvider.ProviderResponse resp = provider.generate(
                                    new AIProvider.ProviderRequest(modelId, prompt, null, 60)
                            ).join();
                            Map<String, Object> mapped = toFrontendResponse(resp);
                            if ("SUCCESS".equals(resp.status()) && resp.text() != null) {
                                sendSafe(emitter, Map.of("type", "model.delta", "modelId", modelId, "chunk", resp.text()));
                            }
                            sendSafe(emitter, Map.of("type", "model.done", "response", mapped));
                            completed.add(mapped);
                        }, streamExecutor)
                ).toList();

                CompletableFuture.allOf(tasks.toArray(new CompletableFuture[0])).join();
                boolean partialFailure = completed.stream().anyMatch(r -> !"SUCCESS".equals(r.get("status")));
                sendSafe(emitter, Map.of(
                        "type", "complete",
                        "result", Map.of(
                                "taskCategory", task,
                                "routedModels", targets,
                                "responses", completed,
                                "partialFailure", partialFailure,
                                "dailyUsed", dailyUsed,
                                "dailyLimit", modelRouter.getDailyLimit()
                        )
                ));
                emitter.complete();
            } catch (Exception ex) {
                sendSafe(emitter, Map.of("type", "error", "error", "Unable to stream Arena responses."));
                emitter.complete();
            }
        });
        return emitter;
    }

    private synchronized void sendSafe(SseEmitter emitter, Object payload) {
        try {
            emitter.send(SseEmitter.event().data(payload));
        } catch (IOException ignored) {
            // Client disconnected cleanly
        }
    }

    private String resolveDisplayName(AIProvider provider, String modelId) {
        return provider.listModels().stream()
                .filter(m -> m.modelCode().equals(modelId))
                .map(AIProvider.ModelMetadata::displayName)
                .findFirst()
                .orElse(modelId);
    }

    private Map<String, Object> toFrontendResponse(AIProvider.ProviderResponse r) {
        String displayName = modelRouter.getProvider(r.providerKey())
                .map(p -> resolveDisplayName(p, r.modelCode()))
                .orElse(r.modelCode());
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("modelId", r.modelCode());
        map.put("provider", r.providerKey());
        map.put("modelDisplayName", displayName);
        map.put("status", r.status());
        if (r.text() != null) map.put("text", r.text());
        if (r.errorCode() != null) map.put("errorCode", r.errorCode());
        if (r.errorMessage() != null) map.put("errorMessage", r.errorMessage());
        map.put("latencyMs", r.latencyMs());
        if (r.inputTokens() != null) map.put("inputTokens", r.inputTokens());
        if (r.outputTokens() != null) map.put("outputTokens", r.outputTokens());
        return map;
    }
}
