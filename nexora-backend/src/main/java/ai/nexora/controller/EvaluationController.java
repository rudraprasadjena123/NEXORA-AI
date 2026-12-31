package ai.nexora.controller;

import ai.nexora.ai.judge.AiJudgeEngine;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.QuotaService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequestMapping("/api/v1")
public class EvaluationController {

    private final ModelRouter modelRouter;
    private final AiJudgeEngine judgeEngine;
    private final QuotaService quotaService;

    public EvaluationController(
            ModelRouter modelRouter,
            AiJudgeEngine judgeEngine,
            QuotaService quotaService) {
        this.modelRouter = modelRouter;
        this.judgeEngine = judgeEngine;
        this.quotaService = quotaService;
    }

    public record ResponseItem(String modelId, String provider, String status, String text) {}
    public record JudgeRequest(
            @NotBlank String question,
            @NotEmpty List<ResponseItem> responses,
            String judgeModelId
    ) {}

    @PostMapping("/evaluations/judge")
    public ResponseEntity<Map<String, Object>> evaluate(
            @Valid @RequestBody JudgeRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }

        String judgeModel = (req.judgeModelId() == null || req.judgeModelId().isBlank())
                ? "gemini-3.5-flash-lite"
                : req.judgeModelId().trim();
        Optional<AIProvider> judgeProviderOpt = modelRouter.findProviderForModel(judgeModel)
                .filter(AIProvider::isConfigured);
        if (judgeProviderOpt.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Selected judge model is not configured.");
        }

        quotaService.consumeQuota(principal.userId(), 1);

        List<AIProvider.ProviderResponse> converted = req.responses().stream()
                .map(r -> new AIProvider.ProviderResponse(
                        r.provider(), r.modelId(), r.status(), r.text(), null, null, 0L, null, null
                ))
                .toList();

        AIProvider judgeProvider = judgeProviderOpt.get();
        AIProvider.ProviderResponse verdict = judgeEngine
                .evaluate(judgeProvider, judgeModel, req.question(), converted, 65)
                .join();

        UsageLog.Outcome outcome = "SUCCESS".equals(verdict.status()) ? UsageLog.Outcome.SUCCESS : UsageLog.Outcome.ERROR;
        quotaService.logUsage(principal.userId(), judgeProvider.providerKey(), judgeModel,
                UsageLog.RequestType.JUDGE, outcome, verdict.inputTokens(), verdict.outputTokens(),
                verdict.latencyMs(), verdict.errorCode());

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
