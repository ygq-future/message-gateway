/** Clamp an offset to the last non-empty page (or the first page when empty). */
export function normalizeListOffset(offset: number, total: number, pageSize: number): number {
  if (total <= 0) return 0;
  const lastPageOffset = Math.floor((total - 1) / pageSize) * pageSize;
  return Math.min(Math.max(0, offset), lastPageOffset);
}
