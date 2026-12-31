-- NEXORA AI — Flyway Migration V5__deletion_lifecycle_and_crypto_versioning.sql
-- Non-destructive hardening from V1–V4:
--   1. Adds explicit account deletion lifecycle columns to `users` (NONE / PENDING / COMPLETED / FAILED).
--   2. Adds `blocked_identities` table so deleted/disabled Firebase UIDs can NEVER silently re-provision
--      a brand-new MySQL user even if remote Firebase Auth deletion failed or IAM is unavailable.
--   3. Adds `encryption_key_version` indexing support note for AES-256-GCM key rotation (column `key_version`
--      already exists on `user_provider_settings` from V1).
-- Never edit V1, V2, V3, or V4.

ALTER TABLE `users`
  ADD COLUMN `deletion_status` ENUM('NONE','PENDING','COMPLETED','FAILED') NOT NULL DEFAULT 'NONE' AFTER `deleted_at`,
  ADD COLUMN `deletion_requested_at` TIMESTAMP NULL AFTER `deletion_status`,
  ADD COLUMN `deletion_error` VARCHAR(255) NULL AFTER `deletion_requested_at`,
  ADD COLUMN `deletion_attempts` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `deletion_error`;

CREATE TABLE `blocked_identities` (
  `firebase_uid` VARCHAR(128) NOT NULL,
  `user_id` CHAR(36) NULL,
  `reason` ENUM('PENDING_DELETION','DELETED','DISABLED') NOT NULL,
  `remote_delete_status` ENUM('PENDING','COMPLETED','FAILED','NOT_REQUIRED') NOT NULL DEFAULT 'PENDING',
  `remote_delete_error` VARCHAR(255) NULL,
  `attempts` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`firebase_uid`),
  KEY `idx_blocked_status` (`remote_delete_status`, `updated_at`),
  CONSTRAINT `fk_blocked_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Index to accelerate key-rotation scans across user_provider_settings
ALTER TABLE `user_provider_settings`
  ADD KEY `idx_ups_key_version` (`key_version`);
