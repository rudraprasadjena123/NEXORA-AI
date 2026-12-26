-- NEXORA AI — Flyway Migration V3__update_free_tier_models.sql
-- Adds OpenRouter :free provider and updates free-tier model catalog without mutating V1/V2.

INSERT INTO `ai_providers` (`id`, `provider_key`, `display_name`, `api_base_url`, `supports_streaming`, `health_status`, `is_enabled`)
VALUES ('11111111-1111-1111-1111-111111111106', 'openrouter', 'OpenRouter (:free)', 'https://openrouter.ai/api/v1', TRUE, 'UNCONFIGURED', TRUE)
ON DUPLICATE KEY UPDATE `display_name` = VALUES(`display_name`);

UPDATE `ai_models` SET `is_active` = FALSE
WHERE `model_code` IN ('gemini-2.5-flash', 'gemini-2.5-pro', 'llama-3.3-70b-versatile');

INSERT INTO `ai_models` (`id`, `provider_id`, `model_code`, `display_name`, `context_window`, `capability_tags`, `is_judge_eligible`, `is_active`) VALUES
  ('22222222-2222-2222-2222-222222222211', '11111111-1111-1111-1111-111111111101', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite', 1000000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222212', '11111111-1111-1111-1111-111111111101', 'gemini-helium', 'Gemini Helium', 1000000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222213', '11111111-1111-1111-1111-111111111101', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', 1000000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222221', '11111111-1111-1111-1111-111111111102', 'openai/gpt-oss-120b', 'GPT-OSS 120B (Groq)', 131072, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111102', 'openai/gpt-oss-20b', 'GPT-OSS 20B (Groq)', 131072, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222223', '11111111-1111-1111-1111-111111111102', 'qwen/qwen3.8-27b', 'Qwen 3.8 27B (Groq)', 131072, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222231', '11111111-1111-1111-1111-111111111106', 'openrouter/free', 'OpenRouter Free Auto', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222232', '11111111-1111-1111-1111-111111111106', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'Nemotron 3 Ultra 550B (Free)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222233', '11111111-1111-1111-1111-111111111106', 'nvidia/nemotron-3.5-super-vl:free', 'Nemotron 3.5 Super (Free)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222234', '11111111-1111-1111-1111-111111111106', 'nvidia/nemotron-3.5-lightning:free', 'Nemotron 3.5 Lightning (Free)', 128000, '["general","coding","education","writing","summarization","reasoning"]', TRUE, TRUE),
  ('22222222-2222-2222-2222-222222222241', '11111111-1111-1111-1111-111111111103', 'qwen2.5:7b', 'Qwen 2.5 7B (Local)', 32768, '["general","coding","education","writing","summarization","reasoning"]', FALSE, TRUE),
  ('22222222-2222-2222-2222-222222222242', '11111111-1111-1111-1111-111111111103', 'deepseek-r1:8b', 'DeepSeek R1 8B (Local)', 32768, '["general","coding","education","writing","summarization","reasoning"]', FALSE, TRUE),
  ('22222222-2222-2222-2222-222222222243', '11111111-1111-1111-1111-111111111103', 'mistral:latest', 'Mistral 7B (Local)', 32768, '["general","coding","education","writing","summarization","reasoning"]', FALSE, TRUE)
ON DUPLICATE KEY UPDATE `display_name` = VALUES(`display_name`), `is_active` = TRUE;
