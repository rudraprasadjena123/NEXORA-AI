package ai.nexora.repository;

import ai.nexora.entity.User;
import ai.nexora.entity.UserMonthlyTokenUsage;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

import java.math.BigDecimal;
import java.time.Instant;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Verifies UserMonthlyTokenUsageRepository reads, inserts, and bulk-updates the reserved
 * MySQL column `year_month` against real MySQL 8.4 with Flyway V1–V7 and Hibernate validate.
 */
@Testcontainers
@DataJpaTest
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
class UserMonthlyTokenUsageMySqlTest {

    @Container
    static final MySQLContainer<?> MYSQL = new MySQLContainer<>(DockerImageName.parse("mysql:8.4"))
            .withDatabaseName("nexora_ai")
            .withUsername("nexora")
            .withPassword("nexora_test");

    @DynamicPropertySource
    static void configureDataSource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::getJdbcUrl);
        registry.add("spring.datasource.username", MYSQL::getUsername);
        registry.add("spring.datasource.password", MYSQL::getPassword);
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
    }

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private UserMonthlyTokenUsageRepository monthlyTokenUsageRepository;

    @Test
    void savesAndUpdatesMonthlyTokenUsageAgainstRealMySql84() {
        User user = new User();
        user.setEmail("monthly-mysql@example.com");
        user.setFullName("Monthly Test");
        user.setFirebaseUid("fb-monthly-mysql");
        user.setEmailVerified(true);
        user = userRepository.saveAndFlush(user);

        String yearMonth = "2027-01";
        UserMonthlyTokenUsage initial = new UserMonthlyTokenUsage();
        initial.setUserId(user.getId());
        initial.setYearMonth(yearMonth);
        initial.setInputTokens(100L);
        initial.setOutputTokens(50L);
        initial.setKnownCostUsd(null);
        monthlyTokenUsageRepository.saveAndFlush(initial);

        int updated1 = monthlyTokenUsageRepository.addTokens(user.getId(), yearMonth, 200L, 150L, Instant.now());
        assertEquals(1, updated1);

        UserMonthlyTokenUsage afterAdd = monthlyTokenUsageRepository
                .findByUserIdAndYearMonth(user.getId(), yearMonth)
                .orElseThrow();
        assertEquals(300L, afterAdd.getInputTokens(), "Persistence context must reflect bulk addTokens update.");
        assertEquals(200L, afterAdd.getOutputTokens());
        assertNull(afterAdd.getKnownCostUsd());

        int updated2 = monthlyTokenUsageRepository.addTokensAndKnownCost(
                user.getId(), yearMonth, 50L, 25L, new BigDecimal("0.012500"), Instant.now());
        assertEquals(1, updated2);

        UserMonthlyTokenUsage afterFirstCost = monthlyTokenUsageRepository
                .findByUserIdAndYearMonth(user.getId(), yearMonth)
                .orElseThrow();
        assertEquals(350L, afterFirstCost.getInputTokens());
        assertEquals(225L, afterFirstCost.getOutputTokens());
        assertEquals(0, new BigDecimal("0.012500").compareTo(afterFirstCost.getKnownCostUsd()));

        int updated3 = monthlyTokenUsageRepository.addTokensAndKnownCost(
                user.getId(), yearMonth, 10L, 5L, new BigDecimal("0.002500"), Instant.now());
        assertEquals(1, updated3);

        UserMonthlyTokenUsage afterSecondCost = monthlyTokenUsageRepository
                .findByUserIdAndYearMonth(user.getId(), yearMonth)
                .orElseThrow();
        assertEquals(360L, afterSecondCost.getInputTokens());
        assertEquals(230L, afterSecondCost.getOutputTokens());
        assertEquals(0, new BigDecimal("0.015000").compareTo(afterSecondCost.getKnownCostUsd()));
    }
}
