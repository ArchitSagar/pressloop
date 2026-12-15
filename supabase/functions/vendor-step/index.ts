// Deno Edge Function. Records a vendor's tap-to-confirm production step.
//   POST {"action":"view","token":"..."}                               what the confirm page shows. Writes nothing.
//   POST {"action":"confirm","token":"...","itemId":"...","step":"..."} records the step with the server clock.
// Anything but POST is refused before the database is touched, because mail scanners and link previews send GET.
// Deploy with --no-verify-jwt: vendors have no login, the 128-bit token is the credential.
// Secrets: APP_ORIGIN (for example https://pressloop.example.workers.dev). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from '../../../packages/core/src/cors.ts';
import {
  createRateLimiter, handleVendorStep,
  type CommitStatus, type ItemFacts, type LookupResult, type VendorStepPorts,
} from '../../../packages/core/src/vendorLink.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const limiter = createRateLimiter(30, 60_000);
const MAX_BODY = 2048;

const appOrigin = Deno.env.get('APP_ORIGIN') ?? '';
const plain = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

const ports: VendorStepPorts = {
  async lookup(hash): Promise<LookupResult | null> {
    const { data, error } = await admin.rpc('vendor_step_lookup', { p_hash: hash });
    if (error) throw new Error(error.message);
    if (!data) return null;
    const t = data.token as Record<string, string | null>;
    return {
      token: {
        tokenHash: t.tokenHash as string, kind: t.kind as 'step' | 'session', vendorId: t.vendorId as string, itemId: t.itemId, step: t.step,
        expiresAtMs: Date.parse(t.expiresAt as string), usedAtMs: t.usedAt ? Date.parse(t.usedAt) : null,
      },
      vendorName: data.vendorName as string,
      company: data.company as string,
      items: (data.items ?? []) as ItemFacts[],
    };
  },
  async commit(hash, itemId, step) {
    const { data, error } = await admin.rpc('vendor_step_commit', { p_hash: hash, p_item: itemId, p_step: step });
    if (error) throw new Error(error.message);
    return data as { status: CommitStatus; date?: string };
  },
};

Deno.serve(async (req) => {
  const cors = { ...plain, ...(corsHeaders(req.headers.get('origin'), appOrigin) ?? {}) };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response(null, { status: cors['access-control-allow-origin'] ? 204 : 403, headers: cors });
  try {
    let body: unknown = null;
    if (req.method === 'POST') {
      const text = await req.text();
      if (text.length > MAX_BODY) return reply(413, { error: 'Too large' });
      try { body = JSON.parse(text); } catch { body = null; }
    }
    const ip = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const res = await handleVendorStep({ method: req.method, body, ip, nowMs: Date.now() }, ports, limiter);
    return reply(res.status, res.body);
  } catch (e) {
    console.error('vendor-step', (e as Error).message);
    return reply(500, { error: 'Something went wrong. Nothing was recorded.' });
  }
});
