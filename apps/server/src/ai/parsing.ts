import { AiParseError, aiPatchSchema, type AiPatch } from './types';

const FENCE_RE = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

export function stripMarkdownFence(content: string): string {
  const trimmed = content.trim();
  const match = FENCE_RE.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

/** Extracts the first JSON object from model output, tolerating prose around a fenced block. */
export function extractJsonObject(content: string): unknown {
  const unfenced = stripMarkdownFence(content);
  const candidates = [unfenced];

  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(unfenced.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // Try the next candidate.
    }
  }
  throw new AiParseError('AI response did not contain a valid JSON object');
}

export function parseAiPatch(value: unknown): AiPatch {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AiParseError('AI response JSON must be an object');
  }
  return aiPatchSchema.parse(value);
}
