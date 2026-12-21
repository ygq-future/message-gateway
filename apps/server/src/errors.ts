export const ERROR_DETAIL_MAX_CHARS = 300;

/** Bounds third-party error text before it reaches logs, audit rows, or API responses. */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, ERROR_DETAIL_MAX_CHARS);
  return String(err).slice(0, ERROR_DETAIL_MAX_CHARS);
}
