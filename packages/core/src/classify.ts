import type { ItemType, TenantConfig } from './types';

/** Decide carton vs label from the item code prefix, using tenant config. */
export function classifyItem(code: string, cfg: TenantConfig): ItemType | null {
  const upper = code.toUpperCase();
  const m = /^[A-Z]+/.exec(upper);
  if (!m) return null;
  const prefix = m[0];
  for (const type of Object.keys(cfg.itemTypes) as ItemType[]) {
    if (cfg.itemTypes[type].codePrefixes.includes(prefix)) return type;
  }
  return null;
}

/** An item is "repeat" when a vendor has printed this exact code before. */
export function isRepeat(code: string, usualVendors: Record<string, string>): boolean {
  return Object.prototype.hasOwnProperty.call(usualVendors, code);
}
