const DAY = 86_400_000;

function toUtc(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
}

/** Whole days an item is late. 0 when on time or not yet due. Dates are ISO yyyy-mm-dd. */
export function daysLate(expectedIso: string | null, todayIso: string, dispatchedIso?: string | null): number {
  if (!expectedIso) return 0;
  const end = dispatchedIso ?? todayIso;
  return Math.max(0, Math.round((toUtc(end) - toUtc(expectedIso)) / DAY));
}
