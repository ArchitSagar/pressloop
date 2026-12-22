/* PressLoop service worker: keeps the app shell openable offline and shows push notifications.
   It never caches data and never touches requests to other origins (Supabase). */
const SHELL = 'pl-shell-v1';
const ASSETS = 'pl-assets';
const ASSET_LIMIT = 60;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.add('/')).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== SHELL && n !== ASSETS).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - ASSET_LIMIT)).map((k) => cache.delete(k)));
}

async function navigate(request) {
  // Only the home page is the shell. Other pages (a vendor link, an error page) must never overwrite it.
  const cacheable = new URL(request.url).pathname === '/';
  try {
    const res = await fetch(request);
    if (cacheable && res.ok && !res.redirected) {
      const copy = res.clone();
      caches.open(SHELL).then((c) => c.put('/', copy));
    }
    return res;
  } catch {
    const cached = await caches.match('/');
    return cached || new Response('You are offline.', { status: 503, headers: { 'content-type': 'text/plain' } });
  }
}

async function asset(request) {
  // During a rollout the server can answer a script or style address with the page itself. Kept, that would break the app for good.
  const isPage = (r) => (r.headers.get('content-type') || '').includes('text/html');
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit && !isPage(hit)) return hit;
  const res = await fetch(request);
  if (res.ok && !isPage(res)) {
    await cache.put(request, res.clone());
    await trim(cache);
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') event.respondWith(navigate(req));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(req));
});

// Same rule as safeUrl in packages/core/src/push.ts. The URL parser decides, so "/\\evil.example" and "/<tab>/evil.example"
// (which browsers read as "//evil.example") are refused.
function sameOriginPath(value) {
  const fallback = '/#today';
  if (typeof value !== 'string' || value.length > 200 || !value.startsWith('/') || /[\u0000-\u0020\u007f\\]/.test(value)) return fallback;
  try {
    const parsed = new URL(value, self.location.origin);
    const path = parsed.pathname + parsed.search + parsed.hash;
    return parsed.origin === self.location.origin && !path.startsWith('//') ? path : fallback;
  } catch {
    return fallback;
  }
}

async function show(event) {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'PressLoop';
  // Every push must show something: iOS withdraws permission from sites that push silently.
  await self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : '',
    tag: typeof data.tag === 'string' ? data.tag : undefined,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: sameOriginPath(data.url) },
  });
  try {
    const open = await self.registration.getNotifications();
    if (self.navigator.setAppBadge) await self.navigator.setAppBadge(open.length);
  } catch {
    /* badges are optional */
  }
}

self.addEventListener('push', (event) => event.waitUntil(show(event)));

async function openUrl(url) {
  const target = new URL(url, self.location.origin).href;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const mine = windows.find((w) => new URL(w.url).origin === self.location.origin);
  if (mine) {
    await mine.focus().catch(() => undefined);
    if ('navigate' in mine) await mine.navigate(target);
    return;
  }
  await self.clients.openWindow(target);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = sameOriginPath(event.notification.data && event.notification.data.url);
  event.waitUntil(openUrl(url).then(async () => {
    if (self.navigator.clearAppBadge && (await self.registration.getNotifications()).length === 0) await self.navigator.clearAppBadge();
  }));
});
