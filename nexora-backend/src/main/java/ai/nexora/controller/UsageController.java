package ai.nexora.controller;

import ai.nexora.dto.ApiDtos.ProviderUsageRow;
import ai.nexora.dto.ApiDtos.RecentUsageRow;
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

        List<ProviderUsageRow> byProvider = usageLogRepository.aggregateByProviderForUser(userId).stream()
                .map(row -> {
                    String pid = String.valueOf(row[0]);
                    return new ProviderUsageRow(
                            pid,
                            providerKeysById.getOrDefault(pid, "unknown"),
                            ((Number) row[1]).longValue(),
                            ((Number) row[2]).longValue(),
                            ((Number) row[3]).longValue(),
                            ((Number) row[4]).longValue(),
                            ((Number) row[5]).doubleValue()
                    );
                })
                .toList();

        List<RecentUsageRow> recentLogs = usageLogRepository
                .findByUserIdOrderByCreatedAtDesc(userId, PageRequest.of(0, 25)).stream()
                .map(u -> new RecentUsageRow(
                        u.getId(),
                        u.getProviderId(),
                        u.getModelId(),
                        u.getRequestType().name(),
                        u.getOutcome().name(),
                        u.getInputTokens(),
                        u.getOutputTokens(),
                        u.getLatencyMs(),
                        u.getErrorSummary(),
                        u.getCreatedAt()
                ))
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
