package ai.nexora.controller;

import ai.nexora.ai.judge.AiJudgeEngine;
import ai.nexora.ai.provider.AIProvider;
import ai.nexora.ai.router.ModelRouter;
import ai.nexora.entity.Conversation;
import ai.nexora.entity.ResponseEvaluation;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.ConversationPersistenceService;
import ai.nexora.service.QuotaService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Size;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.*;

/**
 * Independent AI Judge and bounded 1-round Debate controller.
 * Enforces strict authentication, quota accounting, structured JSON evaluation parsing,
 * and owner-scoped persistence of evaluations, disagreements, and debate rebuttals.
 */
@RestController
@RequestMapping("/api/v1")
public class EvaluationController {

    private static final Logger log = LoggerFactory.getLogger(EvaluationController.class);
    private static final String DEFAULT_JUDGE_MODEL = "gemini-3.5-flash-lite";
    private static final int MAX_DEBATERS = 2;

    private final ModelRouter modelRouter;
    private final AiJudgeEngine judgeEngine;
    private final QuotaService quotaService;
    private final ConversationPersistenceService persistenceService;

    @Autowired
    public EvaluationController(
            ModelRouter modelRouter,
            AiJudgeEngine judgeEngine,
            QuotaService quotaService,
            ConversationPersistenceService persistenceService) {
        this.modelRouter = modelRouter;
        this.judgeEngine = judgeEngine;
        this.quotaService = quotaService;
        this.persistenceService = persistenceService;
    }

    /** Backward-compatible constructor for isolated unit tests. */
    public EvaluationController(
            ModelRouter modelRouter,
            AiJudgeEngine judgeEngine,
            QuotaService quotaService) {
        this(modelRouter, judgeEngine, quotaService, null);
    }

    public record ResponseItem(String modelId, String provider, String modelDisplayName, String status, String text) {}

    public record JudgeRequest(
            @NotBlank @Size(max = 8000) String question,
            @NotEmpty List<ResponseItem> responses,
            String judgeModelId,
            @Size(max = 36) String conversationId,
            @Size(max = 36) String messageId
    ) {
        public JudgeRequest(String question, List<ResponseItem> responses, String judgeModelId) {
            this(question, responses, judgeModelId, null, null);
        }
    }

    public record DebateRequest(
            @NotBlank @Size(max = 8000) String question,
            @NotEmpty List<ResponseItem> initialResponses,
            String judgeModelId,
            @Size(max = 36) String conversationId,
            @Size(max = 36) String messageId
    ) {
        public DebateRequest(String question, List<ResponseItem> initialResponses, String judgeModelId) {
            this(question, initialResponses, judgeModelId, null, null);
        }
    }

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

        ConversationPersistenceService.PersistedTurn turn = persistenceService == null
                ? null
                : persistenceService.resolveTurnForEvaluation(
                        principal.userId(),
                        req.conversationId(),
                        req.messageId(),
                        req.question().trim(),
                        Conversation.Mode.COMPARISON);

        int dailyUsed = quotaService.consumeQuota(principal.userId(), 1);
        int dailyLimit = quotaService.resolveDailyLimit(principal.userId());

        AIProvider.ProviderResponse verdict = judgeEngine
                .evaluate(judgeProvider, judgeModel, req.question().trim(), successful, List.of(), "JUDGE", 65)
                .join();

        logOutcome(principal.userId(), judgeProvider.providerKey(), judgeModel, UsageLog.RequestType.JUDGE, verdict);

        AiJudgeEngine.JudgeEvaluationResult parsed = parseVerdictOrThrow(judgeModel, verdict, "JUDGE");

        String evaluationId = null;
        if (persistenceService != null && turn != null) {
            evaluationId = safePersistEvaluation(
                    principal.userId(),
                    turn.messageId(),
                    judgeModel,
                    ResponseEvaluation.EvaluationType.JUDGE,
                    parsed);
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("evaluation", parsed);
        body.put("dailyUsed", dailyUsed);
        body.put("dailyLimit", dailyLimit);
        if (turn != null) {
            body.put("conversationId", turn.conversationId());
            body.put("messageId", turn.messageId());
        }
        if (evaluationId != null) {
            body.put("evaluationId", evaluationId);
        }
        return ResponseEntity.ok(body);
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

        ConversationPersistenceService.PersistedTurn turn = persistenceService == null
                ? null
                : persistenceService.resolveTurnForEvaluation(
                        principal.userId(),
                        req.conversationId(),
                        req.messageId(),
                        req.question().trim(),
                        Conversation.Mode.DEBATE);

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

        String evaluationId = null;
        if (persistenceService != null && turn != null) {
            safePersistRebuttals(principal.userId(), turn.messageId(), rebuttals);
            evaluationId = safePersistEvaluation(
                    principal.userId(),
                    turn.messageId(),
                    judgeModel,
                    ResponseEvaluation.EvaluationType.DEBATE_VERDICT,
                    parsedVerdict);
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("initialResponses", initialPayloads);
        body.put("rebuttalResponses", rebuttalPayloads);
        body.put("verdict", parsedVerdict);
        body.put("roundsExecuted", 1);
        body.put("dailyUsed", dailyUsed);
        body.put("dailyLimit", dailyLimit);
        if (turn != null) {
            body.put("conversationId", turn.conversationId());
            body.put("messageId", turn.messageId());
        }
        if (evaluationId != null) {
            body.put("evaluationId", evaluationId);
        }
        return ResponseEntity.ok(body);
    }

    private void safePersistRebuttals(
            String userId, String messageId, List<AIProvider.ProviderResponse> rebuttals) {
        try {
            persistenceService.persistModelResponses(userId, messageId, 2, rebuttals);
        } catch (Exception ex) {
            log.warn("Failed to persist debate rebuttals for messageId={}: {}", messageId, ex.getMessage());
        }
    }

    private String safePersistEvaluation(
            String userId,
            String messageId,
            String judgeModel,
            ResponseEvaluation.EvaluationType type,
            AiJudgeEngine.JudgeEvaluationResult parsed) {
        try {
            return persistenceService.persistEvaluation(userId, messageId, judgeModel, type, parsed);
        } catch (Exception ex) {
            log.warn("Failed to persist evaluation for messageId={}: {}", messageId, ex.getMessage());
            return null;
        }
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
