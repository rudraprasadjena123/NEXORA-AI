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
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.*;

/**
 * Independent AI Judge and bounded 1-round Debate controller.
 * Enforces strict authentication, quota accounting, and structured JSON evaluation parsing.
 */
@RestController
@RequestMapping("/api/v1")
public class EvaluationController {

    private static final String DEFAULT_JUDGE_MODEL = "gemini-3.5-flash-lite";
    private static final int MAX_DEBATERS = 2;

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

    public record ResponseItem(String modelId, String provider, String modelDisplayName, String status, String text) {}

    public record JudgeRequest(
            @NotBlank @Size(max = 8000) String question,
            @NotEmpty List<ResponseItem> responses,
            String judgeModelId
    ) {}

    public record DebateRequest(
            @NotBlank @Size(max = 8000) String question,
            @NotEmpty List<ResponseItem> initialResponses,
            String judgeModelId
    ) {}

    @PostMapping("/evaluations/judge")
    public ResponseEntity<Map<String, Object>> evaluate(
            @Valid @RequestBody JudgeRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        List<AIProvider.ProviderResponse> successful = toSuccessfulResponses(req.responses(), 4);
        if (successful.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "At least one successful model response is required.");
        }

        String judgeModel = resolveJudgeModel(req.judgeModelId());
        AIProvider judgeProvider = resolveConfiguredProvider(judgeModel, "Selected judge model is not configured.");

        int dailyUsed = quotaService.consumeQuota(principal.userId(), 1);
        int dailyLimit = quotaService.resolveDailyLimit(principal.userId());

        AIProvider.ProviderResponse verdict = judgeEngine
                .evaluate(judgeProvider, judgeModel, req.question().trim(), successful, List.of(), "JUDGE", 65)
                .join();

        logOutcome(principal.userId(), judgeProvider.providerKey(), judgeModel, UsageLog.RequestType.JUDGE, verdict);

        AiJudgeEngine.JudgeEvaluationResult parsed = parseVerdictOrThrow(judgeModel, verdict, "JUDGE");
        return ResponseEntity.ok(Map.of(
                "evaluation", parsed,
                "dailyUsed", dailyUsed,
                "dailyLimit", dailyLimit
        ));
    }

    @PostMapping("/debate/run")
    public ResponseEntity<Map<String, Object>> runDebate(
            @Valid @RequestBody DebateRequest req,
            @AuthenticationPrincipal AuthenticatedUser principal) {
        requirePrincipal(principal);

        List<AIProvider.ProviderResponse> successful = toSuccessfulResponses(req.initialResponses(), MAX_DEBATERS);
        if (successful.isEmpty()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Run an Arena query first before starting Debate Mode.");
        }

        String judgeModel = resolveJudgeModel(req.judgeModelId());
        AIProvider judgeProvider = resolveConfiguredProvider(judgeModel, "Selected judge model is not configured.");

        // Strictly bounded to 1 rebuttal round across max 2 debaters + 1 judge call
        int totalQuotaUnits = successful.size() + 1;
        int dailyUsed = quotaService.consumeQuota(principal.userId(), totalQuotaUnits);
        int dailyLimit = quotaService.resolveDailyLimit(principal.userId());

        List<AIProvider.ProviderResponse> rebuttals = new ArrayList<>();
        List<Map<String, Object>> rebuttalPayloads = new ArrayList<>();

        for (AIProvider.ProviderResponse participant : successful) {
            Optional<AIProvider> pOpt = modelRouter.findProviderForModel(participant.modelCode())
                    .filter(p -> p.isConfigured() && p.isEnabled());
            if (pOpt.isEmpty()) {
                continue;
            }
            AIProvider provider = pOpt.get();
            String rebuttalPrompt = judgeEngine.buildRebuttalPrompt(req.question().trim(), participant, successful);
            AIProvider.ProviderResponse rebuttal = provider.generate(new AIProvider.ProviderRequest(
                    participant.modelCode(),
                    rebuttalPrompt,
                    "You are participating in a rigorous, concise peer-review debate round. Be constructive and evidence-focused.",
                    65
            )).join();

            logOutcome(principal.userId(), provider.providerKey(), participant.modelCode(), UsageLog.RequestType.DEBATE, rebuttal);
            rebuttals.add(rebuttal);
            rebuttalPayloads.add(toFrontendResponse(rebuttal));
        }

        AIProvider.ProviderResponse verdict = judgeEngine
                .evaluate(judgeProvider, judgeModel, req.question().trim(), successful, rebuttals, "DEBATE_VERDICT", 65)
                .join();
        logOutcome(principal.userId(), judgeProvider.providerKey(), judgeModel, UsageLog.RequestType.DEBATE, verdict);

        AiJudgeEngine.JudgeEvaluationResult parsedVerdict = parseVerdictOrThrow(judgeModel, verdict, "DEBATE_VERDICT");
        List<Map<String, Object>> initialPayloads = successful.stream().map(this::toFrontendResponse).toList();

        return ResponseEntity.ok(Map.of(
                "initialResponses", initialPayloads,
                "rebuttalResponses", rebuttalPayloads,
                "verdict", parsedVerdict,
                "roundsExecuted", 1,
                "dailyUsed", dailyUsed,
                "dailyLimit", dailyLimit
        ));
    }

    private AiJudgeEngine.JudgeEvaluationResult parseVerdictOrThrow(
            String judgeModel, AIProvider.ProviderResponse verdict, String evaluationType) {
        if (!"SUCCESS".equals(verdict.status())) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE,
                    verdict.errorMessage() != null ? verdict.errorMessage() : "Selected judge model is currently unavailable.");
        }
        String displayName = modelRouter.findModelMetadata(judgeModel)
                .map(AIProvider.ModelMetadata::displayName)
                .orElse(judgeModel);
        try {
            return judgeEngine.parseEvaluation(judgeModel, displayName, evaluationType, verdict);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(HttpStatus.BAD_GATEWAY,
                    "Judge model returned unstructured output. Please retry evaluation.");
        }
    }

    private List<AIProvider.ProviderResponse> toSuccessfulResponses(List<ResponseItem> items, int max) {
        if (items == null) return List.of();
        return items.stream()
                .filter(Objects::nonNull)
                .filter(r -> "SUCCESS".equalsIgnoreCase(r.status()) && r.text() != null && !r.text().isBlank())
                .limit(max)
                .map(r -> new AIProvider.ProviderResponse(
                        r.provider() == null ? "unknown" : r.provider(),
                        r.modelId() == null ? "unknown" : r.modelId(),
                        "SUCCESS",
                        r.text(),
                        null, null, 0L, null, null))
                .toList();
    }

    private String resolveJudgeModel(String requested) {
        return (requested == null || requested.isBlank()) ? DEFAULT_JUDGE_MODEL : requested.trim();
    }

    private AIProvider resolveConfiguredProvider(String modelCode, String errorMsg) {
        return modelRouter.findProviderForModel(modelCode)
                .filter(p -> p.isConfigured() && p.isEnabled())
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, errorMsg));
    }

    private void logOutcome(String userId, String providerKey, String modelCode,
                            UsageLog.RequestType type, AIProvider.ProviderResponse r) {
        UsageLog.Outcome outcome = switch (r.status()) {
            case "SUCCESS" -> UsageLog.Outcome.SUCCESS;
            case "PARTIAL" -> UsageLog.Outcome.PARTIAL;
            case "CANCELLED" -> UsageLog.Outcome.CANCELLED;
            case "TIMEOUT" -> UsageLog.Outcome.TIMEOUT;
            case "RATE_LIMITED" -> UsageLog.Outcome.RATE_LIMITED;
            default -> UsageLog.Outcome.ERROR;
        };
        quotaService.logUsage(userId, providerKey, modelCode, type, outcome,
                r.inputTokens(), r.outputTokens(), r.latencyMs(), r.errorCode());
    }

    private Map<String, Object> toFrontendResponse(AIProvider.ProviderResponse r) {
        String displayName = modelRouter.findModelMetadata(r.modelCode())
                .map(AIProvider.ModelMetadata::displayName)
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

    private void requirePrincipal(AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
    }
}
