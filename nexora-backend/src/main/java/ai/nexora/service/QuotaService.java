package ai.nexora.service;

import ai.nexora.entity.AiModelEntity;
import ai.nexora.entity.AiProvider;
import ai.nexora.entity.DailyUserQuota;
import ai.nexora.entity.Subscription;
import ai.nexora.entity.UsageLog;
import ai.nexora.entity.UserMonthlyTokenUsage;
import ai.nexora.exception.GlobalExceptionHandler.ApiException;
import ai.nexora.repository.AiModelRepository;
import ai.nexora.repository.AiProviderRepository;
import ai.nexora.repository.DailyUserQuotaRepository;
import ai.nexora.repository.SubscriptionRepository;
import ai.nexora.repository.UsageLogRepository;
import ai.nexora.repository.UserMonthlyTokenUsageRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.Optional;

/**
 * Atomic MySQL-backed daily quota enforcement, reservation/refund reconciliation
 * (1 quota unit per model call), monthly token budget enforcement, and usage log persistence.
 */
@Service
public class QuotaService {

    private static final Logger log = LoggerFactory.getLogger(QuotaService.class);

    private final DailyUserQuotaRepository quotaRepository;
    private final SubscriptionRepository subscriptionRepository;
    private final UsageLogRepository usageLogRepository;
    private final AiProviderRepository providerRepository;
    private final AiModelRepository modelRepository;
    private final UserMonthlyTokenUsageRepository monthlyTokenUsageRepository;
    private final int defaultDailyLimit;
    private final long defaultMonthlyTokenBudget;

    @Autowired
    public QuotaService(
            DailyUserQuotaRepository quotaRepository,
            SubscriptionRepository subscriptionRepository,
            UsageLogRepository usageLogRepository,
            AiProviderRepository providerRepository,
            AiModelRepository modelRepository,
            UserMonthlyTokenUsageRepository monthlyTokenUsageRepository,
            @Value("${nexora.quota.default-daily-limit:100}") int defaultDailyLimit,
            @Value("${nexora.multi-agent.default-monthly-token-budget:500000}") long defaultMonthlyTokenBudget) {
        this.quotaRepository = quotaRepository;
        this.subscriptionRepository = subscriptionRepository;
        this.usageLogRepository = usageLogRepository;
        this.providerRepository = providerRepository;
        this.modelRepository = modelRepository;
        this.monthlyTokenUsageRepository = monthlyTokenUsageRepository;
        this.defaultDailyLimit = Math.max(1, defaultDailyLimit);
        this.defaultMonthlyTokenBudget = Math.max(1_000L, defaultMonthlyTokenBudget);
    }

    /** Convenience constructor preserving legacy callers/unit tests. */
    public QuotaService(
            DailyUserQuotaRepository quotaRepository,
            SubscriptionRepository subscriptionRepository,
            UsageLogRepository usageLogRepository,
            AiProviderRepository providerRepository,
            AiModelRepository modelRepository,
            int defaultDailyLimit) {
        this(quotaRepository, subscriptionRepository, usageLogRepository,
                providerRepository, modelRepository, null, defaultDailyLimit, 500_000L);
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

    public long resolveMonthlyTokenBudget(String userId) {
        if (userId == null || userId.isBlank()) {
            return defaultMonthlyTokenBudget;
        }
        return subscriptionRepository.findByUserId(userId)
                .map(Subscription::getMonthlyTokenBudget)
                .filter(budget -> budget > 0)
                .orElse(defaultMonthlyTokenBudget);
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

    @Transactional(readOnly = true)
    public long getMonthlyTokensUsed(String userId) {
        if (userId == null || userId.isBlank() || monthlyTokenUsageRepository == null) {
            return 0L;
        }
        return monthlyTokenUsageRepository.findByUserIdAndYearMonth(userId, currentYearMonth())
                .map(u -> u.getInputTokens() + u.getOutputTokens())
                .orElse(0L);
    }

    /**
     * Checks whether the user has enough remaining monthly token budget for `plannedTokens`.
     * Throws 429 TOO_MANY_REQUESTS if the planned run would exceed the subscription budget.
     */
    @Transactional(readOnly = true)
    public void ensureWithinMonthlyTokenBudget(String userId, long plannedTokens) {
        if (userId == null || userId.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "Authenticated user is required.");
        }
        if (monthlyTokenUsageRepository == null) {
            return;
        }
        long budget = resolveMonthlyTokenBudget(userId);
        long used = getMonthlyTokensUsed(userId);
        long needed = Math.max(0L, plannedTokens);
        if (used + needed > budget) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS,
                    "Monthly token budget would be exceeded for this request.");
        }
    }

    /**
     * Atomically reserves `maxModelCalls` daily quota units (strictly 1 unit per model call).
     * Returns the exact number of reserved units.
     */
    @Transactional
    public int reserveQuota(String userId, int maxModelCalls) {
        int units = Math.max(1, maxModelCalls);
        consumeQuota(userId, units);
        return units;
    }

    /**
     * Reconciles a quota reservation when a run finishes or cancels early.
     * Refunds `max(0, reservedUnits - actualCallsExecuted)` atomically so the user is
     * charged strictly 1 quota unit per model call actually executed.
     */
    @Transactional
    public int releaseUnusedQuota(String userId, int reservedUnits, int actualCallsExecuted) {
        if (userId == null || userId.isBlank() || reservedUnits <= 0) {
            return 0;
        }
        int charged = Math.min(reservedUnits, Math.max(0, actualCallsExecuted));
        int refund = reservedUnits - charged;
        if (refund > 0) {
            quotaRepository.decrementSafely(userId, todayKey(), refund, Instant.now());
        }
        return charged;
    }

    /**
     * Records actual token usage into the O(1) monthly rollup table.
     * Passes `knownCostUsd` only when model pricing is explicitly known; null leaves knownCostUsd untouched.
     */
    @Transactional
    public void recordMonthlyTokenUsage(String userId, long inputTokens, long outputTokens, BigDecimal knownCostUsd) {
        if (userId == null || userId.isBlank() || monthlyTokenUsageRepository == null) {
            return;
        }
        long safeIn = Math.max(0L, inputTokens);
        long safeOut = Math.max(0L, outputTokens);
        if (safeIn == 0L && safeOut == 0L && knownCostUsd == null) {
            return;
        }
        String ym = currentYearMonth();
        ensureMonthlyBucketExists(userId, ym);
        Instant now = Instant.now();
        if (knownCostUsd != null) {
            monthlyTokenUsageRepository.addTokensAndKnownCost(userId, ym, safeIn, safeOut, knownCostUsd, now);
        } else {
            monthlyTokenUsageRepository.addTokens(userId, ym, safeIn, safeOut, now);
        }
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
        logUsage(userId, providerKey, modelCode, requestType, outcome,
                inputTokens, outputTokens, latencyMs, null, errorSummary);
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
            BigDecimal knownCostUsd,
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
            // usage_logs.estimated_cost_usd is NOT NULL in V1; authoritative cost status lives on multi_agent_sessions/agent_executions.
            entry.setEstimatedCostUsd(knownCostUsd == null ? BigDecimal.ZERO : knownCostUsd);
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

    private void ensureMonthlyBucketExists(String userId, String yearMonth) {
        if (monthlyTokenUsageRepository.findByUserIdAndYearMonth(userId, yearMonth).isPresent()) {
            return;
        }
        UserMonthlyTokenUsage bucket = new UserMonthlyTokenUsage();
        bucket.setUserId(userId);
        bucket.setYearMonth(yearMonth);
        bucket.setInputTokens(0L);
        bucket.setOutputTokens(0L);
        bucket.setKnownCostUsd(null);
        try {
            monthlyTokenUsageRepository.saveAndFlush(bucket);
        } catch (DataIntegrityViolationException ignored) {
            // Concurrent request already created this month's row.
        }
    }

    private String todayKey() {
        return LocalDate.now(ZoneOffset.UTC).toString();
    }

    private String currentYearMonth() {
        return YearMonth.now(ZoneOffset.UTC).toString();
    }
}
