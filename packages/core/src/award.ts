import type { TenantConfig } from './types';

export interface Quote {
  vendorKey: string;
  rate: number;
}

export interface VendorLoad {
  /** items currently assigned and not yet dispatched */
  openItems: number;
  /** total days late across the vendor's open items */
  delayDays: number;
}

export interface AwardResult {
  winner: string | null;
  rate: number | null;
  /** vendors that tied at the lowest rate before tie-breaks */
  tied: string[];
  /** which rule decided: 'only-quote' | 'lowest-rate' | 'fewest-open-items' | 'least-delay' | 'manual-needed' */
  decidedBy: string;
}

const EPS = 1e-9;

/**
 * Carton award: lowest rate wins. Tie: fewer open items, then less delay.
 * Still tied after all rules -> winner is null and the owner picks.
 */
export function awardCarton(
  quotes: Quote[],
  load: Record<string, VendorLoad>,
  cfg: TenantConfig,
): AwardResult {
  const valid = quotes.filter((q) => Number.isFinite(q.rate) && q.rate > 0);
  if (valid.length === 0) return { winner: null, rate: null, tied: [], decidedBy: 'no-quotes' };
  const min = Math.min(...valid.map((q) => q.rate));
  let tied = valid.filter((q) => q.rate - min < EPS).map((q) => q.vendorKey);
  const rate = min;
  if (valid.length === 1) return { winner: tied[0] ?? null, rate, tied, decidedBy: 'only-quote' };
  if (tied.length === 1) return { winner: tied[0] ?? null, rate, tied, decidedBy: 'lowest-rate' };

  const tiedAtLowest = [...tied];
  for (const rule of cfg.award.tieBreakers) {
    const metric = (k: string) =>
      rule === 'fewest-open-items' ? (load[k]?.openItems ?? 0) : (load[k]?.delayDays ?? 0);
    const best = Math.min(...tied.map(metric));
    tied = tied.filter((k) => metric(k) === best);
    if (tied.length === 1) return { winner: tied[0] ?? null, rate, tied: tiedAtLowest, decidedBy: rule };
  }
  return { winner: null, rate, tied: tiedAtLowest, decidedBy: 'manual-needed' };
}
