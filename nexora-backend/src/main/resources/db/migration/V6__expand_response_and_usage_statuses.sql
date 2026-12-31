-- NEXORA AI — Flyway Migration V6__expand_response_and_usage_statuses.sql
-- Non-destructive upgrade from V1–V5 schema (MySQL 8.4 compatible):
--   1. Adds PARTIAL and CANCELLED to model_responses.status to match streaming runtime outcomes.
--   2. Adds PARTIAL and CANCELLED to usage_logs.outcome for accurate streaming telemetry.
--   3. Adds RESEARCH to usage_logs.request_type for Research Mode search tracking.
-- Never edit V1–V5.

ALTER TABLE `model_responses`
  MODIFY COLUMN `status` ENUM('SUCCESS','PARTIAL','CANCELLED','TIMEOUT','RATE_LIMITED','ERROR') NOT NULL;

ALTER TABLE `usage_logs`
  MODIFY COLUMN `outcome` ENUM('SUCCESS','PARTIAL','CANCELLED','RATE_LIMITED','TIMEOUT','ERROR','QUOTA_BLOCKED') NOT NULL,
  MODIFY COLUMN `request_type` ENUM('ARENA','JUDGE','DEBATE','DOC_QA','RESEARCH','HEALTH') NOT NULL;
