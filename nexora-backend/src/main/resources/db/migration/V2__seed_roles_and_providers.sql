-- NEXORA AI — Flyway Migration V2__seed_roles_and_providers.sql
-- Seeds default RBAC roles and official provider adapter metadata.
-- Note: Zero API keys or default user passwords are seeded here.

INSERT INTO `roles` (`name`, `description`) VALUES
  ('ROLE_USER', 'Standard workspace user with access to own conversations, documents, and usage'),
  ('ROLE_ADMIN', 'Platform administrator managing providers, model catalog, and system health');

INSERT INTO `ai_providers` (`id`, `provider_key`, `display_name`, `api_base_url`, `supports_streaming`, `health_status`, `is_enabled`) VALUES
  ('11111111-1111-1111-1111-111111111101', 'gemini', 'Google Gemini', 'https://generativelanguage.googleapis.com', TRUE, 'UNCONFIGURED', TRUE),
  ('11111111-1111-1111-1111-111111111102', 'groq', 'Groq Cloud', 'https://api.groq.com/openai/v1', TRUE, 'UNCONFIGURED', TRUE),
  ('11111111-1111-1111-1111-111111111103', 'ollama', 'Ollama Local', 'http://localhost:11434', TRUE, 'UNCONFIGURED', TRUE),
  ('11111111-1111-1111-1111-111111111104', 'openai', 'OpenAI (Future Adapter)', 'https://api.openai.com/v1', TRUE, 'UNCONFIGURED', FALSE),
  ('11111111-1111-1111-1111-111111111105', 'anthropic', 'Anthropic Claude (Future Adapter)', 'https://api.anthropic.com/v1', TRUE, 'UNCONFIGURED', FALSE);

INSERT INTO `ai_models` (`id`, `provider_id`, `model_code`, `display_name`, `context_window`, `capability_tags`, `is_judge_eligible`, `is_active`) VALUES
  ('22222222-2222-2222-2222-222222222201', '11111111-1111-1111-1111-111111111101', 'gemini-2.5-flash', 'Gemini 2.5 Flash', 1000000, '["coding","education","writing","summarization","document"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222202', '11111111-1111-1111-1111-111111111101', 'gemini-2.5-pro', 'Gemini 2.5 Pro', 1000000, '["coding","reasoning","document","summarization"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222203', '11111111-1111-1111-1111-111111111102', 'llama-3.3-70b-versatile', 'Llama 3.3 70B (Groq)', 128000, '["coding","reasoning","writing","education","summarization"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222204', '11111111-1111-1111-1111-111111111103', 'llama3.2:latest', 'Llama 3.2 (Local Ollama)', 32768, '["education","writing","summarization"]', FALSE, TRUE);
