-- NEXORA AI — Flyway Migration V1__init_schema.sql
-- Target: MySQL 8.0+ (InnoDB, utf8mb4_unicode_ci)
-- Normalized 17-table relational schema

CREATE TABLE `users` (
  `id` CHAR(36) NOT NULL,
  `email` VARCHAR(255) NOT NULL,
  `full_name` VARCHAR(120) NOT NULL,
  `password_hash` VARCHAR(100) NOT NULL,
  `email_verified` BOOLEAN NOT NULL DEFAULT FALSE,
  `account_status` ENUM('ACTIVE','LOCKED','DELETED') NOT NULL DEFAULT 'ACTIVE',
  `preferred_theme` ENUM('LIGHT','DARK','SYSTEM') NOT NULL DEFAULT 'SYSTEM',
  `reset_token_hash` CHAR(64) NULL,
  `reset_expires_at` TIMESTAMP NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_users_email` (`email`),
  KEY `idx_users_status` (`account_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `roles` (
  `id` TINYINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(50) NOT NULL,
  `description` VARCHAR(255) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_roles_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_roles` (
  `user_id` CHAR(36) NOT NULL,
  `role_id` TINYINT UNSIGNED NOT NULL,
  `assigned_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `role_id`),
  KEY `idx_user_roles_role` (`role_id`),
  CONSTRAINT `fk_user_roles_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_roles_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `subscriptions` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `plan_tier` ENUM('FREE','PRO','TEAM') NOT NULL DEFAULT 'FREE',
  `status` ENUM('ACTIVE','PAST_DUE','CANCELLED') NOT NULL DEFAULT 'ACTIVE',
  `daily_request_limit` INT UNSIGNED NOT NULL DEFAULT 50,
  `monthly_token_budget` BIGINT UNSIGNED NOT NULL DEFAULT 500000,
  `period_start` TIMESTAMP NOT NULL,
  `period_end` TIMESTAMP NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_subscriptions_user` (`user_id`),
  CONSTRAINT `fk_subscriptions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ai_providers` (
  `id` CHAR(36) NOT NULL,
  `provider_key` VARCHAR(40) NOT NULL,
  `display_name` VARCHAR(80) NOT NULL,
  `api_base_url` VARCHAR(255) NULL,
  `supports_streaming` BOOLEAN NOT NULL DEFAULT TRUE,
  `health_status` ENUM('HEALTHY','DEGRADED','UNAVAILABLE','UNCONFIGURED') NOT NULL DEFAULT 'UNCONFIGURED',
  `is_enabled` BOOLEAN NOT NULL DEFAULT TRUE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_providers_key` (`provider_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ai_models` (
  `id` CHAR(36) NOT NULL,
  `provider_id` CHAR(36) NOT NULL,
  `model_code` VARCHAR(100) NOT NULL,
  `display_name` VARCHAR(120) NOT NULL,
  `context_window` INT UNSIGNED NOT NULL DEFAULT 32768,
  `capability_tags` JSON NOT NULL,
  `input_cost_per_1m` DECIMAL(10,4) NULL,
  `output_cost_per_1m` DECIMAL(10,4) NULL,
  `is_judge_eligible` BOOLEAN NOT NULL DEFAULT FALSE,
  `is_active` BOOLEAN NOT NULL DEFAULT TRUE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_provider_model` (`provider_id`, `model_code`),
  KEY `idx_models_active` (`is_active`, `is_judge_eligible`),
  CONSTRAINT `fk_ai_models_provider` FOREIGN KEY (`provider_id`) REFERENCES `ai_providers` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_provider_settings` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `provider_id` CHAR(36) NOT NULL,
  `encrypted_api_key` TEXT NULL,
  `key_iv` VARBINARY(16) NULL,
  `key_version` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  `api_key_last4` CHAR(4) NULL,
  `custom_base_url` VARCHAR(255) NULL,
  `daily_req_limit` INT UNSIGNED NOT NULL DEFAULT 25,
  `is_enabled` BOOLEAN NOT NULL DEFAULT TRUE,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_provider` (`user_id`, `provider_id`),
  CONSTRAINT `fk_ups_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ups_provider` FOREIGN KEY (`provider_id`) REFERENCES `ai_providers` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `uploaded_documents` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `original_filename` VARCHAR(255) NOT NULL,
  `storage_key` VARCHAR(255) NOT NULL,
  `mime_type` VARCHAR(120) NOT NULL,
  `size_bytes` BIGINT UNSIGNED NOT NULL,
  `sha256_checksum` CHAR(64) NOT NULL,
  `extraction_status` ENUM('PENDING','READY','FAILED') NOT NULL DEFAULT 'PENDING',
  `summary_text` TEXT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_doc_storage_key` (`storage_key`),
  KEY `idx_doc_user_created` (`user_id`, `created_at`),
  KEY `idx_doc_user_checksum` (`user_id`, `sha256_checksum`),
  CONSTRAINT `fk_docs_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `document_chunks` (
  `id` CHAR(36) NOT NULL,
  `document_id` CHAR(36) NOT NULL,
  `chunk_index` INT UNSIGNED NOT NULL,
  `page_number` INT UNSIGNED NULL,
  `content` MEDIUMTEXT NOT NULL,
  `token_estimate` INT UNSIGNED NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_doc_chunk_order` (`document_id`, `chunk_index`),
  CONSTRAINT `fk_chunks_doc` FOREIGN KEY (`document_id`) REFERENCES `uploaded_documents` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `conversations` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `title` VARCHAR(180) NOT NULL,
  `mode` ENUM('ARENA','COMPARISON','DEBATE','DOCUMENT_QA') NOT NULL DEFAULT 'ARENA',
  `folder_label` VARCHAR(60) NULL,
  `is_pinned` BOOLEAN NOT NULL DEFAULT FALSE,
  `deleted_at` TIMESTAMP NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_conv_user_updated` (`user_id`, `updated_at`),
  KEY `idx_conv_user_title` (`user_id`, `title`),
  CONSTRAINT `fk_conv_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `messages` (
  `id` CHAR(36) NOT NULL,
  `conversation_id` CHAR(36) NOT NULL,
  `sender_type` ENUM('USER','SYSTEM') NOT NULL DEFAULT 'USER',
  `task_category` ENUM('GENERAL','CODING','EDUCATION','WRITING','SUMMARIZATION','REASONING','DOCUMENT') NOT NULL DEFAULT 'GENERAL',
  `content` MEDIUMTEXT NOT NULL,
  `document_id` CHAR(36) NULL,
  `idempotency_key` CHAR(64) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_msg_idempotency` (`idempotency_key`),
  KEY `idx_msg_conv_created` (`conversation_id`, `created_at`),
  CONSTRAINT `fk_msg_conv` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_msg_doc` FOREIGN KEY (`document_id`) REFERENCES `uploaded_documents` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `model_responses` (
  `id` CHAR(36) NOT NULL,
  `message_id` CHAR(36) NOT NULL,
  `model_id` CHAR(36) NOT NULL,
  `round_number` TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `status` ENUM('SUCCESS','TIMEOUT','RATE_LIMITED','ERROR') NOT NULL,
  `response_text` LONGTEXT NULL,
  `error_code` VARCHAR(60) NULL,
  `latency_ms` INT UNSIGNED NULL,
  `input_tokens` INT UNSIGNED NULL,
  `output_tokens` INT UNSIGNED NULL,
  `estimated_cost_usd` DECIMAL(12,6) NULL,
  `is_favorite` BOOLEAN NOT NULL DEFAULT FALSE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_resp_msg_round` (`message_id`, `round_number`),
  KEY `idx_resp_model_status` (`model_id`, `status`),
  CONSTRAINT `fk_resp_msg` FOREIGN KEY (`message_id`) REFERENCES `messages` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_resp_model` FOREIGN KEY (`model_id`) REFERENCES `ai_models` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `response_evaluations` (
  `id` CHAR(36) NOT NULL,
  `message_id` CHAR(36) NOT NULL,
  `judge_model_id` CHAR(36) NOT NULL,
  `evaluation_type` ENUM('COMPARISON','JUDGE','DEBATE_VERDICT') NOT NULL,
  `rubric_json` JSON NOT NULL,
  `similarities_json` JSON NULL,
  `missing_info_json` JSON NULL,
  `consolidated_answer` LONGTEXT NOT NULL,
  `uncertainty_notes` TEXT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_eval_message` (`message_id`, `evaluation_type`),
  CONSTRAINT `fk_eval_msg` FOREIGN KEY (`message_id`) REFERENCES `messages` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_eval_judge` FOREIGN KEY (`judge_model_id`) REFERENCES `ai_models` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `disagreements` (
  `id` CHAR(36) NOT NULL,
  `evaluation_id` CHAR(36) NOT NULL,
  `topic` VARCHAR(160) NOT NULL,
  `severity` ENUM('LOW','MEDIUM','HIGH') NOT NULL,
  `disagreement_type` ENUM('CONTRADICTION','UNSUPPORTED_CLAIM','SCOPE_GAP','TONE_DIFF') NOT NULL,
  `model_a_response_id` CHAR(36) NULL,
  `model_b_response_id` CHAR(36) NULL,
  `explanation` TEXT NOT NULL,
  `evidence_note` TEXT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_disagree_eval_sev` (`evaluation_id`, `severity`),
  CONSTRAINT `fk_disagree_eval` FOREIGN KEY (`evaluation_id`) REFERENCES `response_evaluations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_disagree_model_a` FOREIGN KEY (`model_a_response_id`) REFERENCES `model_responses` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_disagree_model_b` FOREIGN KEY (`model_b_response_id`) REFERENCES `model_responses` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `prompt_templates` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NULL,
  `title` VARCHAR(140) NOT NULL,
  `task_category` ENUM('CODING','EDUCATION','WRITING','SUMMARIZATION','REASONING','DOCUMENT') NOT NULL,
  `template_body` TEXT NOT NULL,
  `is_public` BOOLEAN NOT NULL DEFAULT FALSE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_tpl_category` (`task_category`, `is_public`),
  CONSTRAINT `fk_tpl_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `usage_logs` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` CHAR(36) NOT NULL,
  `provider_id` CHAR(36) NOT NULL,
  `model_id` CHAR(36) NULL,
  `request_type` ENUM('ARENA','JUDGE','DEBATE','DOC_QA','HEALTH') NOT NULL,
  `outcome` ENUM('SUCCESS','RATE_LIMITED','TIMEOUT','ERROR','QUOTA_BLOCKED') NOT NULL,
  `input_tokens` INT UNSIGNED NOT NULL DEFAULT 0,
  `output_tokens` INT UNSIGNED NOT NULL DEFAULT 0,
  `estimated_cost_usd` DECIMAL(12,6) NOT NULL DEFAULT 0.000000,
  `latency_ms` INT UNSIGNED NULL,
  `error_summary` VARCHAR(255) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_usage_user_date` (`user_id`, `created_at`),
  KEY `idx_usage_provider_outcome` (`provider_id`, `outcome`, `created_at`),
  CONSTRAINT `fk_usage_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_usage_provider` FOREIGN KEY (`provider_id`) REFERENCES `ai_providers` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_usage_model` FOREIGN KEY (`model_id`) REFERENCES `ai_models` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user_feedback` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `model_response_id` CHAR(36) NOT NULL,
  `rating` ENUM('HELPFUL','NOT_HELPFUL','FLAGGED') NOT NULL,
  `comment` VARCHAR(1000) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_feedback_user_resp` (`user_id`, `model_response_id`),
  CONSTRAINT `fk_fb_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_fb_resp` FOREIGN KEY (`model_response_id`) REFERENCES `model_responses` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
