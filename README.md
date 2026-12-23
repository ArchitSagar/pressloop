# PressLoop

Purchase-order to vendor-quote to delivery tracking for print and pack businesses.

See [docs/TEAM.md](docs/TEAM.md) for the agent team and definition of done. Start any new session with [HANDOFF.md](HANDOFF.md).

## Layout
- `packages/core` TypeScript domain logic: PO parser (one plug-in per customer format), carton award rule, label slabs, vendor reply reader, delay maths.
- `config/tenants/*.json` everything client-specific: customer, vendors, item code rules, slabs, steps, email templates.
- `supabase/migrations` schema. Every table has `tenant_id` and RLS. Rows are archived, never deleted.
- `fixtures` fake POs, vendor replies and `scenarios.json`. Regenerate with `npm run fixtures` (needs python3 + reportlab).

## Develop
```
npm install
npm test
npm run typecheck
```
Copy `.env.example` to `.env` for local keys. Never commit `.env`.

## Rules encoded
- Labels (`LAB`) are fixed-rate, printing only. Cartons (`PIC`, `FPIC`, `APIC`, `PTOC`) are quoted.
- Carton award: lowest rate; tie goes to fewer open items, then less delay; still tied needs a manual pick.
- Repeat items go to the usual vendor; it changes only when the owner awards a job.
