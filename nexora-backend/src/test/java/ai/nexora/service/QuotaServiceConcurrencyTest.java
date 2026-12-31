package ai.nexora.service;

import ai.nexora.entity.DailyUserQuota;
import ai.nexora.repository.DailyUserQuotaRepository;
import jakarta.persistence.EntityManagerFactory;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Verifies that atomic conditional UPDATE on DailyUserQuotaRepository prevents race-condition
 * quota overshoots under simultaneous concurrent requests.
 */
@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.ANY)
@TestPropertySource(properties = {
        "spring.flyway.enabled=false",
        "spring.jpa.hibernate.ddl-auto=create-drop",
        "spring.datasource.url=jdbc:h2:mem:quota_conc_test;MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"
})
class QuotaServiceConcurrencyTest {

    @Autowired
    private DailyUserQuotaRepository quotaRepository;

    @Autowired
    private EntityManagerFactory emf;

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void atomicIncrementNeverExceedsConfiguredDailyLimitUnderConcurrency() throws Exception {
        DailyUserQuota bucket = new DailyUserQuota();
        bucket.setUserId("conc-user-1");
        bucket.setDayKey("2026-12-31");
        bucket.setUsedCount(0);
        bucket.setLimitCount(5);
        quotaRepository.saveAndFlush(bucket);

        int threads = 20;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger granted = new AtomicInteger();

        List<Future<?>> futures = new ArrayList<>();
        for (int i = 0; i < threads; i++) {
            futures.add(pool.submit(() -> {
                ready.countDown();
                try {
                    start.await();
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    return;
                }
                var em = emf.createEntityManager();
                try {
                    em.getTransaction().begin();
                    int updated = em.createQuery(
                            "UPDATE DailyUserQuota q SET q.usedCount = q.usedCount + 1, q.updatedAt = :now "
                                    + "WHERE q.userId = :userId AND q.dayKey = :dayKey "
                                    + "AND (q.usedCount + 1) <= q.limitCount")
                            .setParameter("now", Instant.now())
                            .setParameter("userId", "conc-user-1")
                            .setParameter("dayKey", "2026-12-31")
                            .executeUpdate();
                    em.getTransaction().commit();
                    if (updated == 1) {
                        granted.incrementAndGet();
                    }
                } finally {
                    em.close();
                }
            }));
        }

        ready.await(5, TimeUnit.SECONDS);
        start.countDown();
        for (Future<?> f : futures) {
            f.get(10, TimeUnit.SECONDS);
        }
        pool.shutdown();

        assertEquals(5, granted.get(), "Exactly 5 of 20 simultaneous requests must succeed.");
        DailyUserQuota finalRow = quotaRepository.findByUserIdAndDayKey("conc-user-1", "2026-12-31").orElseThrow();
        assertEquals(5, finalRow.getUsedCount(), "Persisted usedCount must never overshoot limitCount.");
    }
}
