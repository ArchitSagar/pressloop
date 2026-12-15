/** Dependency free: Deno loads this file directly from the Edge Functions. */

/** CORS for browser callers. Only the app's own origin gets headers; the bridge sends no Origin and needs none. */
export function corsHeaders(requestOrigin: string | null, allowedOrigin: string): Record<string, string> | null {
  const allowed = allowedOrigin.trim().replace(/\/+$/, '');
  if (!allowed || requestOrigin !== allowed) return null;
  return {
    'access-control-allow-origin': allowed,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, apikey, x-client-info',
    'access-control-max-age': '600',
    vary: 'origin',
  };
}
