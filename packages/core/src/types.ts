export type ItemType = 'carton' | 'label';

export interface TextItem {
  page: number;
  x: number;
  /** distance from page top, grows downward */
  y: number;
  str: string;
}

export interface ParsedPoItem {
  srNo: number;
  code: string;
  codeSuffix: string | null;
  description: string;
  qty: number;
  poRate: number;
  amount: number;
  /** ISO date yyyy-mm-dd */
  deliveryDate: string | null;
}

export interface ParsedPo {
  parser: string;
  poNumber: string;
  /** ISO date */
  poDate: string | null;
  items: ParsedPoItem[];
  subtotal: number | null;
  warnings: string[];
}

export interface PoParser {
  key: string;
  parse(items: TextItem[]): ParsedPo;
}

export interface VendorConfig {
  key: string;
  name: string;
  type: ItemType;
  email: string;
  active: boolean;
  slabs?: { upToQty: number; rate: number }[];
}

export interface TenantConfig {
  tenantKey: string;
  businessName: string;
  timezone: string;
  currency: string;
  customer: { key: string; name: string; parser: string; poNumberPattern: string };
  itemTypes: Record<ItemType, { label: string; codePrefixes: string[]; pricing: 'quoted' | 'fixed'; steps: string[] }>;
  vendors: VendorConfig[];
  award: { rule: 'lowest-rate'; tieBreakers: ('fewest-open-items' | 'least-delay')[] };
  reminders: { channel: 'gmail'; delayGraceDays: number };
  emailTemplates: Record<string, { subject: string; columns?: string[] }>;
}
