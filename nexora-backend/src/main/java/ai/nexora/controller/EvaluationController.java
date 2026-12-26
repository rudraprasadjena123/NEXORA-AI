package ai.nexora.controller;

import ai.nexora.ai.judge.AiJudgeEngine;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequestMapping("/api/v1")
public class EvaluationController {

    private final ModelRouter modelRouter;
    private final AiJudgeEngine judgeEngine;

    public EvaluationController(ModelRouter modelRouter, AiJudgeEngine judgeEngine) {
        this.modelRouter = modelRouter;
        this.judgeEngine = judgeEngine;
    }

    public record ResponseItem(String modelId, String provider, String status, String text) {}
    public record JudgeRequest(String question, List<ResponseItem> responses, String judgeModelId) {}

    @PostMapping("/evaluations/judge")
    public ResponseEntity<Map<String, Object>> evaluate(@RequestBody JudgeRequest req, Authentication auth) {
        if (req.question() == null || req.question().isBlank() || req.responses() == null || req.responses().isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Question and at least one model response are required."));
        }
        String judgeModel = (req.judgeModelId() == null || req.judgeModelId().isBlank())
                ? "gemini-3.5-flash-lite"
                : req.judgeModelId();
        Optional<AIProvider> judgeProviderOpt = modelRouter.findProviderForModel(judgeModel);
        if (judgeProviderOpt.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Selected judge model is not supported."));
        }
        modelRouter.consumeQuota(auth != null ? auth.getName() : "anonymous", 1);

        List<AIProvider.ProviderResponse> converted = req.responses().stream()
                .map(r -> new AIProvider.ProviderResponse(
                        r.provider(), r.modelId(), r.status(), r.text(), null, null, 0L, null, null
                ))
                .toList();

        AIProvider.ProviderResponse verdict = judgeEngine
                .evaluate(judgeProviderOpt.get(), judgeModel, req.question(), converted, 60)
                .join();

        return ResponseEntity.ok(Map.of(
                "evaluation", Map.of(
                        "judgeModelId", judgeModel,
                        "judgeModelName", judgeModel,
                        "evaluationType", "JUDGE",
                        "consolidatedAnswer", verdict.text() != null ? verdict.text() : "",
                        "disclaimer", AiJudgeEngine.DISCLAIMER,
                        "latencyMs", verdict.latencyMs(),
                        "status", verdict.status()
                )
        ));
    }
}
