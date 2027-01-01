-- NEXORA AI — Flyway Migration V7__multi_agent_orchestration.sql
-- Non-destructive additive upgrade from V1–V6 schema (MySQL 8.4 compatible):
--   1. Expands ENUMs on conversations.mode, usage_logs.request_type, response_evaluations.evaluation_type.
--   2. Adds multi_agent_sessions, agent_executions, agent_evidence_links for full traceability.
--   3. Adds user_monthly_token_usage for O(1) enforcement of subscriptions.monthly_token_budget.
--   4. Stores cost as nullable DECIMAL + explicit cost_status ('UNKNOWN','ESTIMATED','ACTUAL')
--      so unseeded model prices are NEVER misrepresented as $0.
-- Never edit V1–V6.

-- 1. Non-destructive ENUM expansions on existing tables
ALTER TABLE `conversations`
  MODIFY COLUMN `mode` ENUM('ARENA','COMPARISON','DEBATE','DOCUMENT_QA','MULTI_AGENT') NOT NULL DEFAULT 'ARENA';

ALTER TABLE `usage_logs`
  MODIFY COLUMN `request_type` ENUM('ARENA','JUDGE','DEBATE','DOC_QA','RESEARCH','HEALTH','MULTI_AGENT') NOT NULL;

ALTER TABLE `response_evaluations`
  MODIFY COLUMN `evaluation_type` ENUM('COMPARISON','JUDGE','DEBATE_VERDICT','CONSENSUS') NOT NULL;

-- 2. Top-level multi-agent session record
CREATE TABLE `multi_agent_sessions` (
  `id` CHAR(36) NOT NULL,
  `conversation_id` CHAR(36) NOT NULL,
  `message_id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `idempotency_key` CHAR(64) NULL,
  `strategy` ENUM('PARALLEL','SEQUENTIAL','DEBATE','CONSENSUS','RESEARCH_ASSISTED') NOT NULL,
  `status` ENUM('PLANNING','RUNNING','COMPLETED','PARTIAL','CANCELLED','TIMEOUT','FAILED','BUDGET_EXCEEDED') NOT NULL DEFAULT 'PLANNING',
  `requested_agents` TINYINT UNSIGNED NOT NULL,
  `max_calls` INT UNSIGNED NOT NULL,
  `calls_executed` INT UNSIGNED NOT NULL DEFAULT 0,
  `max_rounds` TINYINT UNSIGNED NOT NULL,
  `rounds_executed` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `token_budget` INT UNSIGNED NOT NULL,
  `input_tokens_total` INT UNSIGNED NOT NULL DEFAULT 0,
  `output_tokens_total` INT UNSIGNED NOT NULL DEFAULT 0,
  `max_duration_ms` INT UNSIGNED NOT NULL,
  `estimated_cost_usd` DECIMAL(10,6) NULL,
  `actual_cost_usd` DECIMAL(10,6) NULL,
  `cost_status` ENUM('UNKNOWN','ESTIMATED','ACTUAL') NOT NULL DEFAULT 'UNKNOWN',
  `quota_reserved` INT UNSIGNED NOT NULL DEFAULT 0,
  `quota_charged` INT UNSIGNED NOT NULL DEFAULT 0,
  `consensus_score` DECIMAL(5,2) NULL,
  `consensus_criteria_json` JSON NULL,
  `final_answer` LONGTEXT NULL,
  `uncertainty_notes` TEXT NULL,
  `plan_json` JSON NOT NULL,
  `error_summary` TEXT NULL,
  `started_at` TIMESTAMP NULL,
  `completed_at` TIMESTAMP NULL,
  `duration_ms` INT UNSIGNED NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ma_session_idempotency` (`idempotency_key`),
  KEY `idx_ma_session_user_created` (`user_id`, `created_at`),
  KEY `idx_ma_session_conv_created` (`conversation_id`, `created_at`),
  KEY `idx_ma_session_status` (`status`),
  CONSTRAINT `fk_ma_session_conv` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ma_session_msg` FOREIGN KEY (`message_id`) REFERENCES `messages` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ma_session_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Individual agent role execution rows (decoupled from model_id uniqueness)
CREATE TABLE `agent_executions` (
  `id` CHAR(36) NOT NULL,
  `session_id` CHAR(36) NOT NULL,
  `parent_execution_id` CHAR(36) NULL,
  `agent_slot` TINYINT UNSIGNED NOT NULL,
  `role_key` VARCHAR(32) NOT NULL,
  `stage_index` TINYINT UNSIGNED NOT NULL,
  `round_number` TINYINT UNSIGNED NOT NULL,
  `provider_id` VARCHAR(64) NOT NULL,
  `model_id` VARCHAR(128) NOT NULL,
  `status` ENUM('SUCCESS','PARTIAL','CANCELLED','TIMEOUT','RATE_LIMITED','ERROR','SKIPPED','BUDGET_EXCEEDED') NOT NULL,
  `system_prompt_version` VARCHAR(32) NOT NULL,
  `input_summary_hash` CHAR(64) NOT NULL,
  `output_text` LONGTEXT NULL,
  `structured_json` JSON NULL,
  `input_tokens` INT UNSIGNED NULL,
  `output_tokens` INT UNSIGNED NULL,
  `estimated_cost_usd` DECIMAL(10,6) NULL,
  `cost_status` ENUM('UNKNOWN','ESTIMATED','ACTUAL') NOT NULL DEFAULT 'UNKNOWN',
  `latency_ms` INT UNSIGNED NULL,
  `ttft_ms` INT UNSIGNED NULL,
  `fallback_used` BOOLEAN NOT NULL DEFAULT FALSE,
  `retry_count` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `error_code` VARCHAR(64) NULL,
  `error_message` VARCHAR(512) NULL,
  `started_at` TIMESTAMP NULL,
  `completed_at` TIMESTAMP NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_agent_exec_slot` (`session_id`, `stage_index`, `round_number`, `agent_slot`),
  KEY `idx_agent_exec_session_role` (`session_id`, `role_key`),
  KEY `idx_agent_exec_parent` (`parent_execution_id`),
  CONSTRAINT `fk_agent_exec_session` FOREIGN KEY (`session_id`) REFERENCES `multi_agent_sessions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_agent_exec_parent` FOREIGN KEY (`parent_execution_id`) REFERENCES `agent_executions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Evidence traceability from final synthesis or individual executions back to sources
CREATE TABLE `agent_evidence_links` (
  `id` CHAR(36) NOT NULL,
  `session_id` CHAR(36) NOT NULL,
  `agent_execution_id` CHAR(36) NULL,
  `source_type` ENUM('RESEARCH_SOURCE','DOCUMENT_CHUNK','AGENT_EXECUTION') NOT NULL,
  `source_id` VARCHAR(64) NOT NULL,
  `citation_label` VARCHAR(32) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_evidence_session_exec` (`session_id`, `agent_execution_id`),
  KEY `idx_evidence_source` (`source_type`, `source_id`),
  CONSTRAINT `fk_evidence_session` FOREIGN KEY (`session_id`) REFERENCES `multi_agent_sessions` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_evidence_exec` FOREIGN KEY (`agent_execution_id`) REFERENCES `agent_executions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Monthly token usage rollup for O(1) enforcement of subscriptions.monthly_token_budget
CREATE TABLE `user_monthly_token_usage` (
  `user_id` CHAR(36) NOT NULL,
  `year_month` CHAR(7) NOT NULL,
  `input_tokens` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `output_tokens` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `known_cost_usd` DECIMAL(12,6) NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `year_month`),
  CONSTRAINT `fk_monthly_tokens_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
