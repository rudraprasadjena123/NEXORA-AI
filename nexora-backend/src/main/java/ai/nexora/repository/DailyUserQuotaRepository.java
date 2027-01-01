package ai.nexora.repository;

import ai.nexora.entity.DailyUserQuota;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.Optional;

public interface DailyUserQuotaRepository extends JpaRepository<DailyUserQuota, DailyUserQuota.QuotaId> {

    Optional<DailyUserQuota> findByUserIdAndDayKey(String userId, String dayKey);

    /**
     * Atomic conditional increment preventing race conditions under concurrent requests.
     * Returns 1 when quota was incremented, 0 when the user would exceed limit_count.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE DailyUserQuota q SET q.usedCount = q.usedCount + :delta, q.updatedAt = :now "
            + "WHERE q.userId = :userId AND q.dayKey = :dayKey AND (q.usedCount + :delta) <= q.limitCount")
    int incrementIfWithinLimit(
            @Param("userId") String userId,
            @Param("dayKey") String dayKey,
            @Param("delta") int delta,
            @Param("now") Instant now);

    /**
     * Atomic refund of unused reserved quota units, clamped so used_count never becomes negative.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("UPDATE DailyUserQuota q SET "
            + "q.usedCount = CASE WHEN q.usedCount >= :delta THEN q.usedCount - :delta ELSE 0 END, "
            + "q.updatedAt = :now "
            + "WHERE q.userId = :userId AND q.dayKey = :dayKey")
    int decrementSafely(
            @Param("userId") String userId,
            @Param("dayKey") String dayKey,
            @Param("delta") int delta,
            @Param("now") Instant now);
}
