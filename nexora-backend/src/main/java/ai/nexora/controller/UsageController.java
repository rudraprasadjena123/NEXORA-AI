package ai.nexora.controller;

import ai.nexora.entity.AiProvider;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.UsageLogRepository;
import ai.nexora.security.AuthenticatedUser;
import ai.nexora.service.QuotaService;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.*;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/v1/usage")
public class UsageController {

    private final QuotaService quotaService;
    private final UsageLogRepository usageLogRepository;
    private final AiProviderRepository providerRepository;

    public UsageController(
            QuotaService quotaService,
            UsageLogRepository usageLogRepository,
            AiProviderRepository providerRepository) {
        this.quotaService = quotaService;
        this.usageLogRepository = usageLogRepository;
        this.providerRepository = providerRepository;
    }

    @GetMapping("/summary")
    public Map<String, Object> summary(@AuthenticationPrincipal AuthenticatedUser principal) {
        if (principal == null || principal.userId() == null) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }
        String userId = principal.userId();

        int dailyUsed = quotaService.getDailyUsed(userId);
        int dailyLimit = quotaService.resolveDailyLimit(userId);

        long totalCalls = 0L;
        long totalSuccess = 0L;
        long totalFailed = 0L;
        long totalInputTokens = 0L;
        long totalOutputTokens = 0L;

        for (Object[] row : usageLogRepository.aggregateByOutcomeForUser(userId)) {
            UsageLog.Outcome outcome = (UsageLog.Outcome) row[0];
            long count = ((Number) row[1]).longValue();
            long inTok = ((Number) row[2]).longValue();
            long outTok = ((Number) row[3]).longValue();
            totalCalls += count;
            totalInputTokens += inTok;
            totalOutputTokens += outTok;
            if (outcome == UsageLog.Outcome.SUCCESS) {
                totalSuccess += count;
            } else {
                totalFailed += count;
            }
        }

        Map<String, String> providerKeysById = providerRepository.findAll().stream()
                .collect(Collectors.toMap(AiProvider::getId, AiProvider::getProviderKey, (a, b) -> a));

        List<Map<String, Object>> byProvider = usageLogRepository.aggregateByProviderForUser(userId).stream()
                .map(row -> {
                    String pid = String.valueOf(row[0]);
                    String pKey = providerKeysById.getOrDefault(pid, "unknown");
                    long total = ((Number) row[1]).longValue();
                    long succeeded = ((Number) row[2]).longValue();
                    long inTok = ((Number) row[3]).longValue();
                    long outTok = ((Number) row[4]).longValue();
                    double avgLatency = ((Number) row[5]).doubleValue();

                    Map<String, Object> item = new LinkedHashMap<>();
                    // Canonical backend fields (backward compatibility)
                    item.put("providerId", pid);
                    item.put("providerKey", pKey);
                    item.put("totalCalls", total);
                    item.put("successCalls", succeeded);
                    item.put("inputTokens", inTok);
                    item.put("outputTokens", outTok);
                    item.put("avgLatencyMs", Math.round(avgLatency));
                    // Frontend UsageView aliases
                    item.put("provider", pKey);
                    item.put("total", total);
                    item.put("succeeded", succeeded);
                    item.put("failed", Math.max(0L, total - succeeded));
                    return item;
                })
                .toList();

        List<Map<String, Object>> recentLogs = usageLogRepository
                .findByUserIdOrderByCreatedAtDesc(userId, PageRequest.of(0, 25)).stream()
                .map(u -> {
                    String pKey = providerKeysById.getOrDefault(u.getProviderId(), "unknown");
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", u.getId());
                    item.put("providerId", u.getProviderId());
                    item.put("provider", pKey);
                    item.put("modelId", u.getModelId() == null ? "" : u.getModelId());
                    item.put("requestType", u.getRequestType().name());
                    item.put("outcome", u.getOutcome().name());
                    item.put("inputTokens", u.getInputTokens());
                    item.put("outputTokens", u.getOutputTokens());
                    item.put("latencyMs", u.getLatencyMs() == null ? 0 : u.getLatencyMs());
                    item.put("errorSummary", u.getErrorSummary());
                    if (u.getErrorSummary() != null && !u.getErrorSummary().isBlank()) {
                        item.put("errorCode", u.getErrorSummary());
                    }
                    item.put("createdAt", u.getCreatedAt());
                    item.put("timestamp", u.getCreatedAt().toString());
                    return item;
                })
                .toList();

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("dailyUsed", dailyUsed);
        result.put("dailyLimit", dailyLimit);
        result.put("totalCalls", totalCalls);
        result.put("totalSuccess", totalSuccess);
        result.put("totalFailed", totalFailed);
        result.put("totalInputTokens", totalInputTokens);
        result.put("totalOutputTokens", totalOutputTokens);
        result.put("byProvider", byProvider);
        result.put("recentLogs", recentLogs);
        return result;
    }
}
