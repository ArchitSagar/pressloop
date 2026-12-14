import type { ItemType, TenantConfig } from './types';

const need = (cond: boolean, msg: string) => {
  if (!cond) throw new Error(`Invalid tenant config: ${msg}`);
};

/** Cheap structural validation so a bad config fails loudly at load time. */
export function validateConfig(raw: unknown): TenantConfig {
  const c = raw as TenantConfig;
  need(!!c && typeof c === 'object', 'not an object');
  need(typeof c.tenantKey === 'string' && c.tenantKey.length > 0, 'tenantKey');
  need(!!c.customer?.parser, 'customer.parser');
  new RegExp(c.customer.poNumberPattern);
  const seen = new Set<string>();
  for (const type of ['carton', 'label'] as ItemType[]) {
    need(Array.isArray(c.itemTypes?.[type]?.codePrefixes), `itemTypes.${type}.codePrefixes`);
    for (const p of c.itemTypes[type].codePrefixes) {
      need(!seen.has(p), `code prefix ${p} used by two item types`);
      seen.add(p);
    }
  }
  const keys = new Set<string>();
  for (const v of c.vendors ?? []) {
    need(!keys.has(v.key), `duplicate vendor ${v.key}`);
    keys.add(v.key);
    need(v.type === 'carton' || v.type === 'label', `vendor ${v.key} type`);
    if (v.slabs) {
      let prev = 0;
      for (const s of v.slabs) {
        need(s.upToQty > prev, `vendor ${v.key} slabs must ascend`);
        prev = s.upToQty;
      }
    }
  }
  return c;
}

/** Fixed slab price for a quantity (labels). Returns null when no slab fits. */
export function slabRate(
  cfg: TenantConfig,
  vendorKey: string,
  qty: number,
): number | null {
  const v = cfg.vendors.find((x) => x.key === vendorKey);
  const slab = v?.slabs?.find((s) => qty <= s.upToQty);
  return slab ? slab.rate : null;
}
