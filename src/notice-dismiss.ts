// Dismissed notices. Hiding a notice is not a decision, so the fact that it was
// hidden outlives a restart — but only while it keeps describing work the
// reader has already seen. New work (a higher count, a new review id) brings it
// back, so nothing can be hidden forever by mistake.
export type DismissedMap = Record<string, string>;

const KEY = 'reader-dismissed-banners';

export function readDismissed(): DismissedMap {
  try {
    const raw = localStorage.getItem(KEY);
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as DismissedMap : {};
  } catch { return {}; }
}

export function writeDismissed(value: DismissedMap): void {
  // A full or unavailable storage only costs the reader the memory of having
  // closed the notice; it must never break rendering.
  try { localStorage.setItem(KEY, JSON.stringify(value)); } catch { /* ignore */ }
}

type Progress = {
  segments?: number; translatedSegments?: number;
  unresolvedSegments?: unknown[]; pendingSegments?: unknown[];
} | null | undefined;

export function progressSignature(translation: Progress): string {
  return [
    translation?.segments || 0,
    translation?.translatedSegments || 0,
    translation?.unresolvedSegments?.length || 0,
    translation?.pendingSegments?.length || 0
  ].join('|');
}

// Same segment counts as when it was dismissed means nothing new happened;
// fewer unresolved segments means the reader made progress by hand and does
// not need reminding.
export function progressVisible(signature: string, stored?: string): boolean {
  if (!stored) return true;
  const now = signature.split('|').map(Number);
  const then = stored.split('|').map(Number);
  if (now[0] !== then[0] || now[1] !== then[1]) return true;
  return now[2] > then[2] || now[3] > then[3];
}

export function reviewsSignature(reviews: { id: string }[]): string {
  return reviews.map(item => item.id).join('|');
}

// Ids are stored joined by "|", so an id never spans two entries.
export function reviewsVisible(reviews: { id: string }[], stored?: string): boolean {
  if (!stored) return true;
  const known = new Set(stored.split('|'));
  return reviews.some(item => !known.has(item.id));
}
