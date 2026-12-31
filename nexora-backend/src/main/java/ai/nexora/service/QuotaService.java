package ai.nexora.service;

import ai.nexora.entity.AiModelEntity;
import ai.nexora.entity.AiProvider;
import ai.nexora.entity.DailyUserQuota;
import ai.nexora.entity.Subscription;
import ai.nexora.entity.UsageLog;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AiModelRepository;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.DailyUserQuotaRepository;
import ai.nexora.repository.SubscriptionRepository;
import ai.nexora.repository.UsageLogRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Optional;

/**
 * Atomic MySQL-backed daily quota enforcement and usage log persistence.
 * Replaces the legacy in-memory ConcurrentHashMap inside ModelRouter.
 */
@Service
public class QuotaService {

    private static final Logger log = LoggerFactory.getLogger(QuotaService.class);

    private final DailyUserQuotaRepository quotaRepository;
    private final SubscriptionRepository subscriptionRepository;
    private final UsageLogRepository usageLogRepository;
    private final AiProviderRepository providerRepository;
    private final AiModelRepository modelRepository;
    private final int defaultDailyLimit;

    public QuotaService(
            DailyUserQuotaRepository quotaRepository,
            SubscriptionRepository subscriptionRepository,
            UsageLogRepository usageLogRepository,
            AiProviderRepository providerRepository,
            AiModelRepository modelRepository,
            @Value("${nexora.quota.default-daily-limit:100}") int defaultDailyLimit) {
        this.quotaRepository = quotaRepository;
        this.subscriptionRepository = subscriptionRepository;
        this.usageLogRepository = usageLogRepository;
        this.providerRepository = providerRepository;
        this.modelRepository = modelRepository;
        this.defaultDailyLimit = Math.max(1, defaultDailyLimit);
    }

    public int resolveDailyLimit(String userId) {
        if (userId == null || userId.isBlank()) {
            return defaultDailyLimit;
        }
        return subscriptionRepository.findByUserId(userId)
                .map(Subscription::getDailyRequestLimit)
                .filter(limit -> limit > 0)
                .orElse(defaultDailyLimit);
    }

    @Transactional(readOnly = true)
    public int getDailyUsed(String userId) {
        if (userId == null || userId.isBlank()) {
            return 0;
        }
        return quotaRepository.findByUserIdAndDayKey(userId, todayKey())
                .map(DailyUserQuota::getUsedCount)
                .orElse(0);
    }

    @Transactional
    public int consumeQuota(String userId, int count) {
        if (userId == null || userId.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authenticated user is required.");
        }
        int delta = Math.max(1, count);
        String dayKey = todayKey();
        int limit = resolveDailyLimit(userId);
        ensureBucketExists(userId, dayKey, limit);

        int updated = quotaRepository.incrementIfWithinLimit(userId, dayKey, delta, Instant.now());
        if (updated == 0) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "Daily request quota reached.");
        }
        return quotaRepository.findByUserIdAndDayKey(userId, dayKey)
                .map(DailyUserQuota::getUsedCount)
                .orElse(delta);
    }

    @Transactional
    public void logUsage(
            String userId,
            String providerKey,
            String modelCode,
            UsageLog.RequestType requestType,
            UsageLog.Outcome outcome,
            Integer inputTokens,
            Integer outputTokens,
            Long latencyMs,
            String errorSummary) {
        if (userId == null || userId.isBlank() || providerKey == null) {
            return;
        }
        try {
            Optional<AiProvider> providerOpt = providerRepository.findByProviderKey(providerKey);
            if (providerOpt.isEmpty()) {
                return;
            }
            UsageLog entry = new UsageLog();
            entry.setUserId(userId);
            entry.setProviderId(providerOpt.get().getId());
            if (modelCode != null && !modelCode.isBlank()) {
                modelRepository.findByModelCode(modelCode)
                        .map(AiModelEntity::getId)
                        .ifPresent(entry::setModelId);
            }
            entry.setRequestType(requestType);
            entry.setOutcome(outcome);
            entry.setInputTokens(inputTokens == null ? 0 : Math.max(0, inputTokens));
            entry.setOutputTokens(outputTokens == null ? 0 : Math.max(0, outputTokens));
            entry.setEstimatedCostUsd(BigDecimal.ZERO);
            entry.setLatencyMs(latencyMs == null ? null : (int) Math.min(Integer.MAX_VALUE, Math.max(0, latencyMs)));
            if (errorSummary != null && !errorSummary.isBlank()) {
                entry.setErrorSummary(errorSummary.length() > 255 ? errorSummary.substring(0, 255) : errorSummary);
            }
            usageLogRepository.save(entry);
        } catch (Exception ex) {
            log.warn("Could not record usage log for provider={} outcome={}", providerKey, outcome);
        }
    }

    private void ensureBucketExists(String userId, String dayKey, int limit) {
        if (quotaRepository.findByUserIdAndDayKey(userId, dayKey).isPresent()) {
            return;
        }
        DailyUserQuota bucket = new DailyUserQuota();
        bucket.setUserId(userId);
        bucket.setDayKey(dayKey);
        bucket.setUsedCount(0);
        bucket.setLimitCount(limit);
        try {
            quotaRepository.saveAndFlush(bucket);
        } catch (DataIntegrityViolationException ignored) {
            // Concurrent request already created today's row.
        }
    }

    private String todayKey() {
        return LocalDate.now(ZoneOffset.UTC).toString();
    }
}
