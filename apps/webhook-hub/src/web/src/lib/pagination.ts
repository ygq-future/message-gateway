/** Clamp an offset to the last non-empty page (or the first page when empty). */
export function normalizeListOffset(offset: number, total: number, pageSize: number): number {
  if (total <= 0) return 0;
  const lastPageOffset = Math.floor((total - 1) / pageSize) * pageSize;
  return Math.min(Math.max(0, offset), lastPageOffset);
}

/** Parse a user-entered 1-based page number and clamp it into [1, pages]. */
export function parseJumpPage(raw: string, pages: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(Math.max(1, pages), Math.max(1, parsed));
}
