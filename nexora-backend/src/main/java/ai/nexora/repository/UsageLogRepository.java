package ai.nexora.repository;

import ai.nexora.entity.UsageLog;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

public interface UsageLogRepository extends JpaRepository<UsageLog, Long> {

    List<UsageLog> findByUserIdOrderByCreatedAtDesc(String userId, Pageable pageable);

    @Query("SELECT u.outcome, COUNT(u), COALESCE(SUM(u.inputTokens), 0), COALESCE(SUM(u.outputTokens), 0) "
            + "FROM UsageLog u WHERE u.userId = :userId GROUP BY u.outcome")
    List<Object[]> aggregateByOutcomeForUser(@Param("userId") String userId);

    @Query("SELECT u.providerId, COUNT(u), "
            + "SUM(CASE WHEN u.outcome = ai.nexora.entity.UsageLog.Outcome.SUCCESS THEN 1 ELSE 0 END), "
            + "COALESCE(SUM(u.inputTokens), 0), COALESCE(SUM(u.outputTokens), 0), COALESCE(AVG(u.latencyMs), 0) "
            + "FROM UsageLog u WHERE u.userId = :userId GROUP BY u.providerId")
    List<Object[]> aggregateByProviderForUser(@Param("userId") String userId);
}
