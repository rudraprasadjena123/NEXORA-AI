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

            // Verify V7 multi-agent schema, enum expansions, unknown cost defaults, and slot uniqueness
            assertTrue(result.migrationsExecuted >= 7, "Expected V1–V7 migrations to run.");

            stmt.executeUpdate("INSERT INTO conversations (id, user_id, title, mode) VALUES ('c-ma', 'u-1', 'MA Session', 'MULTI_AGENT')");
            stmt.executeUpdate("INSERT INTO messages (id, conversation_id, sender_type, task_category, content) VALUES ('m-ma', 'c-ma', 'USER', 'REASONING', 'compare')");
            stmt.executeUpdate("INSERT INTO usage_logs (user_id, provider_id, model_id, request_type, outcome) "
                    + "VALUES ('u-1', '" + providerId + "', '" + modelId + "', 'MULTI_AGENT', 'SUCCESS')");
            stmt.executeUpdate("INSERT INTO response_evaluations (id, message_id, judge_model_id, evaluation_type, rubric_json, consolidated_answer) "
                    + "VALUES ('ev-cons', 'm-ma', '" + modelId + "', 'CONSENSUS', '[]', 'Consensus answer')");

            stmt.executeUpdate("INSERT INTO multi_agent_sessions "
                    + "(id, conversation_id, message_id, user_id, strategy, status, requested_agents, max_calls, max_rounds, token_budget, max_duration_ms, plan_json) "
                    + "VALUES ('ma-1', 'c-ma', 'm-ma', 'u-1', 'DEBATE', 'COMPLETED', 4, 6, 2, 24000, 120000, '{}')");

            try (ResultSet rs = stmt.executeQuery("SELECT cost_status, estimated_cost_usd, actual_cost_usd FROM multi_agent_sessions WHERE id = 'ma-1'")) {
                assertTrue(rs.next());
                assertEquals("UNKNOWN", rs.getString("cost_status"), "Cost must default to UNKNOWN when prices are unseeded.");
                assertNull(rs.getBigDecimal("estimated_cost_usd"));
                assertNull(rs.getBigDecimal("actual_cost_usd"));
            }

            // Two different roles sharing the same model in the same stage & round MUST succeed
            stmt.executeUpdate("INSERT INTO agent_executions "
                    + "(id, session_id, agent_slot, role_key, stage_index, round_number, provider_id, model_id, status, system_prompt_version, input_summary_hash) "
                    + "VALUES ('ae-1', 'ma-1', 1, 'ANALYST', 0, 1, 'gemini', '" + modelId + "', 'SUCCESS', 'v1.0', '" + "a".repeat(64) + "')");
            stmt.executeUpdate("INSERT INTO agent_executions "
                    + "(id, session_id, agent_slot, role_key, stage_index, round_number, provider_id, model_id, status, system_prompt_version, input_summary_hash) "
                    + "VALUES ('ae-2', 'ma-1', 2, 'CRITICAL_REVIEWER', 0, 1, 'gemini', '" + modelId + "', 'SUCCESS', 'v1.0', '" + "b".repeat(64) + "')");

            stmt.executeUpdate("INSERT INTO agent_evidence_links (id, session_id, agent_execution_id, source_type, source_id, citation_label) "
                    + "VALUES ('el-1', 'ma-1', NULL, 'AGENT_EXECUTION', 'ae-1', '[A1]')");

            stmt.executeUpdate("INSERT INTO user_monthly_token_usage (user_id, `year_month`, input_tokens, output_tokens) "
                    + "VALUES ('u-1', '2027-01', 100, 200)");

            try (ResultSet rs = stmt.executeQuery("SELECT COUNT(*) FROM agent_executions WHERE session_id = 'ma-1'")) {
                assertTrue(rs.next());
                assertEquals(2, rs.getInt(1));
            }
        }
    }
}
