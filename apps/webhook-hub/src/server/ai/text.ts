export const AI_INPUT_HEAD_CHARS = 3200;
export const AI_INPUT_TAIL_CHARS = 800;
export const AI_INPUT_MAX_CHARS = AI_INPUT_HEAD_CHARS + AI_INPUT_TAIL_CHARS;

/** Keeps a 3200-character head and 800-character tail of the outbound AI input. */
export function truncateForAi(text: string): string {
  if (text.length <= AI_INPUT_MAX_CHARS) return text;
  return text.slice(0, AI_INPUT_HEAD_CHARS) + text.slice(-AI_INPUT_TAIL_CHARS);
}
