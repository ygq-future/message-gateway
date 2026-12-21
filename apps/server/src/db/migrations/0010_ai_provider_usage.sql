ALTER TABLE ai_providers ADD COLUMN analysis_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN success_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN prompt_tokens INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN completion_tokens INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ai_providers ADD COLUMN stats_updated_at TEXT;
--> statement-breakpoint
WITH requests AS (
  SELECT created_at,
    json_extract(stage_ai_json, '$.providerId') AS provider,
    json_extract(stage_ai_json, '$.status') AS outcome,
    coalesce(json_extract(stage_ai_json, '$.tokenUsage.promptTokens'), 0) AS prompt,
    coalesce(json_extract(stage_ai_json, '$.tokenUsage.completionTokens'), 0) AS completion,
    json_extract(stage_ai_json, '$.tokenUsage.totalTokens') AS total
  FROM event_audits
  WHERE json_valid(stage_ai_json) AND json_extract(stage_ai_json, '$.externalRequestMade') = 1
), usage AS (
  SELECT provider, count(*) AS analyses, sum(outcome = 'ok') AS successes,
    sum(prompt) AS prompts, sum(completion) AS completions,
    sum(coalesce(total, prompt + completion)) AS tokens,
    strftime('%Y-%m-%dT%H:%M:%fZ', max(created_at) / 1000.0, 'unixepoch') AS last_request
  FROM requests
  WHERE outcome IN ('ok', 'timeout', 'http_error', 'request_error', 'parse_error', 'corrupted_placeholder')
  GROUP BY provider
)
UPDATE ai_providers SET
  analysis_count = usage.analyses,
  success_count = usage.successes,
  failure_count = usage.analyses - usage.successes,
  prompt_tokens = usage.prompts,
  completion_tokens = usage.completions,
  total_tokens = usage.tokens,
  stats_updated_at = usage.last_request
FROM usage WHERE ai_providers.id = usage.provider;
