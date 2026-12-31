-- NEXORA AI — Flyway Migration V4__firebase_auth_and_hardening.sql
-- Non-destructive upgrade from V1–V3 schema:
--   1. Adds Firebase UID identity mapping (single identity provider) and makes password_hash nullable.
--   2. Adds DB-backed daily_user_quotas (atomic quota enforcement, replacing in-memory maps).
--   3. Adds audit_logs, research_sources, bookmarks, and selected_agents tables.
--   4. Registers optional Cerebras and Cloudflare Workers AI providers (UNCONFIGURED until API keys are set).
--   5. Marks Ollama disabled by default (is_enabled = FALSE); local developers opt in via OLLAMA_ENABLED=true.
--
-- Legacy user migration strategy (safe for existing V1–V3 databases):
--   - Existing rows keep password_hash intact and start with firebase_uid = NULL.
--   - MySQL UNIQUE index allows multiple NULL values while guaranteeing ZERO duplicate non-null firebase_uid values.
--   - On first authenticated Firebase login, UserAccountService looks up by firebase_uid first.
--     If not found and the Firebase ID token has email_verified = true, it links the existing row
--     WHERE LOWER(email) = LOWER(token.email) AND firebase_uid IS NULL (never overwriting a different UID).
--   - Otherwise a new user row is provisioned with password_hash = NULL and firebase_uid = token.uid.

-- 1. Upgrade users table safely
ALTER TABLE `users`
  ADD COLUMN `firebase_uid` VARCHAR(128) NULL AFTER `id`,
  ADD COLUMN `photo_url` VARCHAR(512) NULL AFTER `full_name`,
  ADD COLUMN `auth_provider` VARCHAR(40) NULL AFTER `email_verified`,
  ADD COLUMN `last_login_at` TIMESTAMP NULL AFTER `reset_expires_at`,
  ADD COLUMN `deleted_at` TIMESTAMP NULL AFTER `last_login_at`,
  MODIFY COLUMN `password_hash` VARCHAR(100) NULL,
  ADD UNIQUE KEY `uk_users_firebase_uid` (`firebase_uid`),
  ADD KEY `idx_users_email_firebase` (`email`, `firebase_uid`);

-- 2. Atomic database-backed daily quota buckets per user
CREATE TABLE `daily_user_quotas` (
  `user_id` CHAR(36) NOT NULL,
  `day_key` CHAR(10) NOT NULL,
  `used_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `limit_count` INT UNSIGNED NOT NULL DEFAULT 100,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `day_key`),
  CONSTRAINT `fk_quota_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Security audit logs for sensitive operations
CREATE TABLE `audit_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` CHAR(36) NULL,
  `request_id` VARCHAR(64) NULL,
  `action` VARCHAR(64) NOT NULL,
  `outcome` ENUM('SUCCESS','FAILURE','DENIED') NOT NULL,
  `ip_hash` CHAR(64) NULL,
  `details_json` JSON NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_user_created` (`user_id`, `created_at`),
  KEY `idx_audit_action_created` (`action`, `created_at`),
  CONSTRAINT `fk_audit_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Research Mode source attribution storage
CREATE TABLE `research_sources` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `conversation_id` CHAR(36) NULL,
  `search_provider` VARCHAR(40) NOT NULL,
  `query_text` VARCHAR(500) NOT NULL,
  `source_url` VARCHAR(1024) NOT NULL,
  `source_title` VARCHAR(300) NOT NULL,
  `snippet` TEXT NULL,
  `retrieved_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_research_user_time` (`user_id`, `retrieved_at`),
  CONSTRAINT `fk_research_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_research_conv` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. User bookmarks
CREATE TABLE `bookmarks` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `conversation_id` CHAR(36) NOT NULL,
  `note` VARCHAR(500) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_bookmark_user_conv` (`user_id`, `conversation_id`),
  CONSTRAINT `fk_bookmark_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bookmark_conv` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Per-user selected agent defaults / preferences
CREATE TABLE `selected_agents` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `model_code` VARCHAR(120) NOT NULL,
  `provider_key` VARCHAR(40) NOT NULL,
  `sort_order` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_selected_agent_user_model` (`user_id`, `model_code`),
  CONSTRAINT `fk_sel_agent_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Keep Ollama optional & disabled by default in production DBs
UPDATE `ai_providers`
SET `is_enabled` = FALSE, `health_status` = 'UNCONFIGURED'
WHERE `provider_key` = 'ollama';

-- 8. Seed optional Cerebras and Cloudflare Workers AI providers (real verified endpoints; UNCONFIGURED until keys exist)
INSERT INTO `ai_providers` (`id`, `provider_key`, `display_name`, `api_base_url`, `supports_streaming`, `health_status`, `is_enabled`) VALUES
  ('11111111-1111-1111-1111-111111111107', 'cerebras', 'Cerebras Inference', 'https://api.cerebras.ai/v1', TRUE, 'UNCONFIGURED', TRUE),
  ('11111111-1111-1111-1111-111111111108', 'cloudflare', 'Cloudflare Workers AI', 'https://api.cloudflare.com/client/v4', TRUE, 'UNCONFIGURED', TRUE)
ON DUPLICATE KEY UPDATE `display_name` = VALUES(`display_name`);

INSERT INTO `ai_models` (`id`, `provider_id`, `model_code`, `display_name`, `context_window`, `capability_tags`, `is_judge_eligible`, `is_active`) VALUES
  ('22222222-2222-2222-2222-222222222251', '11111111-1111-1111-1111-111111111107', 'llama-3.3-70b', 'Llama 3.3 70B (Cerebras)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222252', '11111111-1111-1111-1111-111111111107', 'llama3.1-8b', 'Llama 3.1 8B (Cerebras)', 128000, '["general","coding","education","writing","summarization"]', FALSE, TRUE),
  ('22222222-2222-2222-2222-222222222253', '11111111-1111-1111-1111-111111111107', 'gpt-oss-120b', 'GPT-OSS 120B (Cerebras)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222254', '11111111-1111-1111-1111-111111111107', 'qwen-3.8-27b', 'Qwen 3.8 27B (Cerebras)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222261', '11111111-1111-1111-1111-111111111108', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'Llama 3.3 70B FP8 (Cloudflare)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222262', '11111111-1111-1111-1111-111111111108', '@cf/meta/llama-3.1-8b-instruct', 'Llama 3.1 8B (Cloudflare)', 128000, '["general","coding","education","writing","summarization"]', FALSE, TRUE),
  ('22222222-2222-2222-2222-222222222263', '11111111-1111-1111-1111-111111111108', '@cf/meta/llama-4-scout-17b-16e-instruct', 'Llama 4 Scout 17B (Cloudflare)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE)
ON DUPLICATE KEY UPDATE `display_name` = VALUES(`display_name`), `is_active` = TRUE;
