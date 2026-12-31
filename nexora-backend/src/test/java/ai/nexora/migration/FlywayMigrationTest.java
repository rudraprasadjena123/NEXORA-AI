package ai.nexora.migration;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Verifies Flyway migrations V1–V5 apply cleanly against real MySQL 8.4 via Testcontainers.
 * Intentionally NOT disabled without Docker so CI never silently skips real MySQL verification.
 */
@Testcontainers
class FlywayMigrationTest {

    @Container
    static final MySQLContainer<?> MYSQL = new MySQLContainer<>(DockerImageName.parse("mysql:8.4"))
            .withDatabaseName("nexora_ai")
            .withUsername("nexora")
            .withPassword("nexora_test");

    @Test
    void migratesSchemaFromV1ThroughV5AndEnforcesDeletionLifecycleAndBlocklist() throws Exception {
        String jdbcUrl = MYSQL.getJdbcUrl();
        String username = MYSQL.getUsername();
        String password = MYSQL.getPassword();

        Flyway flyway = Flyway.configure()
                .dataSource(jdbcUrl, username, password)
                .locations("classpath:db/migration")
                .load();

        var result = flyway.migrate();
        assertTrue(result.migrationsExecuted >= 6, "Expected V1–V6 migrations to run.");

        try (Connection conn = DriverManager.getConnection(jdbcUrl, username, password);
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

            // Verify V6 enum expansion on model_responses.status and usage_logs
            stmt.executeUpdate("INSERT INTO conversations (id, user_id, title, mode) VALUES ('c-1', 'u-1', 'Test', 'ARENA')");
            stmt.executeUpdate("INSERT INTO messages (id, conversation_id, sender_type, task_category, content) VALUES ('m-1', 'c-1', 'USER', 'GENERAL', 'hi')");

            String modelId;
            String providerId;
            try (ResultSet rs = stmt.executeQuery("SELECT id, provider_id FROM ai_models LIMIT 1")) {
                assertTrue(rs.next());
                modelId = rs.getString("id");
                providerId = rs.getString("provider_id");
            }

            stmt.executeUpdate("INSERT INTO model_responses (id, message_id, model_id, round_number, status, response_text) "
                    + "VALUES ('r-partial', 'm-1', '" + modelId + "', 1, 'PARTIAL', 'half')");
            stmt.executeUpdate("INSERT INTO model_responses (id, message_id, model_id, round_number, status, response_text) "
                    + "VALUES ('r-cancel', 'm-1', '" + modelId + "', 1, 'CANCELLED', NULL)");

            stmt.executeUpdate("INSERT INTO usage_logs (user_id, provider_id, model_id, request_type, outcome) "
                    + "VALUES ('u-1', '" + providerId + "', '" + modelId + "', 'ARENA', 'PARTIAL')");
            stmt.executeUpdate("INSERT INTO usage_logs (user_id, provider_id, model_id, request_type, outcome) "
                    + "VALUES ('u-1', '" + providerId + "', '" + modelId + "', 'RESEARCH', 'CANCELLED')");

            try (ResultSet rs = stmt.executeQuery("SELECT COUNT(*) FROM model_responses WHERE status IN ('PARTIAL', 'CANCELLED')")) {
                assertTrue(rs.next());
                assertEquals(2, rs.getInt(1), "V6 must allow PARTIAL and CANCELLED in model_responses.status.");
            }

            try (ResultSet rs = stmt.executeQuery("SELECT COUNT(*) FROM usage_logs WHERE outcome IN ('PARTIAL', 'CANCELLED')")) {
                assertTrue(rs.next());
                assertEquals(2, rs.getInt(1), "V6 must allow PARTIAL and CANCELLED in usage_logs.outcome.");
            }

            try (ResultSet rs = stmt.executeQuery("SELECT COUNT(*) FROM usage_logs WHERE request_type = 'RESEARCH'")) {
                assertTrue(rs.next());
                assertEquals(1, rs.getInt(1), "V6 must allow RESEARCH in usage_logs.request_type.");
            }
        }
    }
}
