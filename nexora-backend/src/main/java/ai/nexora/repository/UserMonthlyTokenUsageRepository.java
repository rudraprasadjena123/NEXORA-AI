package ai.nexora.repository;

import ai.nexora.entity.UserMonthlyTokenUsage;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.Optional;

public interface UserMonthlyTokenUsageRepository extends JpaRepository<UserMonthlyTokenUsage, UserMonthlyTokenUsage.UsageId> {

    Optional<UserMonthlyTokenUsage> findByUserIdAndYearMonth(String userId, String yearMonth);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE UserMonthlyTokenUsage u "
            + "SET u.inputTokens = u.inputTokens + :inTokens, "
            + "u.outputTokens = u.outputTokens + :outTokens, "
            + "u.updatedAt = :now "
            + "WHERE u.userId = :userId AND u.yearMonth = :yearMonth")
    int addTokens(
            @Param("userId") String userId,
            @Param("yearMonth") String yearMonth,
            @Param("inTokens") long inTokens,
            @Param("outTokens") long outTokens,
            @Param("now") Instant now);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE UserMonthlyTokenUsage u "
            + "SET u.inputTokens = u.inputTokens + :inTokens, "
            + "u.outputTokens = u.outputTokens + :outTokens, "
            + "u.knownCostUsd = CASE WHEN u.knownCostUsd IS NULL THEN :cost ELSE u.knownCostUsd + :cost END, "
            + "u.updatedAt = :now "
            + "WHERE u.userId = :userId AND u.yearMonth = :yearMonth")
    int addTokensAndKnownCost(
            @Param("userId") String userId,
            @Param("yearMonth") String yearMonth,
            @Param("inTokens") long inTokens,
            @Param("outTokens") long outTokens,
            @Param("cost") BigDecimal cost,
            @Param("now") Instant now);
}
