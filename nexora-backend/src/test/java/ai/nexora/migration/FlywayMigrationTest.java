package ai.nexora.migration;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Verifies Flyway migrations V1–V5 apply cleanly on an H2 MySQL-mode database.
 * IMPORTANT: Always also test against actual MySQL 8.4 (see docker-compose.yml and Phase 3 commands).
 */
class FlywayMigrationTest {

    @Test
    void migratesSchemaFromV1ThroughV5AndEnforcesDeletionLifecycleAndBlocklist() throws Exception {
        String jdbcUrl = "jdbc:h2:mem:nexora_flyway_test;MODE=MySQL;DATABASE_TO_LOWER=TRUE;NON_KEYWORDS=USER,VALUE;DB_CLOSE_DELAY=-1";

        Flyway flyway = Flyway.configure()
                .dataSource(jdbcUrl, "sa", "")
                .locations("classpath:db/migration")
                .load();

        var result = flyway.migrate();
        assertTrue(result.migrationsExecuted >= 5, "Expected V1–V5 migrations to run.");

        try (Connection conn = DriverManager.getConnection(jdbcUrl, "sa", "");
             Statement stmt = conn.createStatement()) {

            try (ResultSet rs = stmt.executeQuery("SELECT is_enabled, health_status FROM ai_providers WHERE provider_key = 'ollama'")) {
                assertTrue(rs.next());
                assertFalse(rs.getBoolean("is_enabled"), "Ollama must be disabled by default after V4.");
                assertEquals("UNCONFIGURED", rs.getString("health_status"));
            }

            try (ResultSet rs = stmt.executeQuery("SELECT COUNT(*) FROM ai_providers WHERE provider_key IN ('cerebras', 'cloudflare')")) {
                assertTrue(rs.next());
                assertEquals(2, rs.getInt(1), "Optional Cerebras and Cloudflare providers must be seeded.");
            }

            stmt.executeUpdate(
                    "INSERT INTO users (id, firebase_uid, email, full_name, password_hash, email_verified, deletion_status) "
                            + "VALUES ('u-1', 'fb-uid-1', 'a@example.com', 'A', NULL, TRUE, 'NONE')");
            stmt.executeUpdate(
                    "INSERT INTO blocked_identities (firebase_uid, user_id, reason, remote_delete_status) "
                            + "VALUES ('fb-uid-del', NULL, 'DELETED', 'FAILED')");

            try (ResultSet rs = stmt.executeQuery("SELECT reason, remote_delete_status FROM blocked_identities WHERE firebase_uid = 'fb-uid-del'")) {
                assertTrue(rs.next());
                assertEquals("DELETED", rs.getString("reason"));
                assertEquals("FAILED", rs.getString("remote_delete_status"));
            }
        }
    }
}
