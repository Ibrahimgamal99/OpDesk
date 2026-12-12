/**
 * OpDesk service worker.
 *
 * Two jobs:
 *  1. Incoming-call notifications while the tab is backgrounded but still alive
 *     (registration.showNotification(), driven by the app: mobile Chrome forbids
 *     `new Notification()`, so the app goes through this registration).
 *  2. Web Push (VAPID): wake a backgrounded or closed tab for an incoming call. Browser
 *     push is userVisibleOnly, so it cannot silently answer the way a native app can; it
 *     shows a call notification the user taps to open OpDesk, which then re-registers
 *     SIP over WSS so the INVITE can reach it.
 *
 * Messages posted to the app (App.tsx listens):
 *  - {type:'opdesk:incoming-call', payload}       a push arrived while a tab is alive
 *  - {type:'opdesk:notification-action', action, payload}   the user tapped a notification
 *    ('answer' for the Answer action, 'open' otherwise)
 *  - {type:'opdesk:resubscribe'}                  the push subscription was rotated
 */

// Activate immediately so notifications work on the first load without a reload.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const CALL_TAG = 'opdesk-incoming-call';
const ICON = '/favicon.svg';
const DEFAULT_NAME = 'OpDesk';

// --- Branding (Settings -> Branding) -----------------------------------------
// A worker has no page to read the branding from, and it is started cold for a push, so
// the public GET /api/branding is kept in the Cache API. A push uses the cached copy at
// once and refreshes it for next time; only the very first push waits for the network,
// and never more than BRAND_WAIT_MS.
const BRAND_CACHE = 'opdesk-brand';
const BRAND_URL = '/api/branding';
const BRAND_WAIT_MS = 1500;

async function brand() {
  const fallback = { name: DEFAULT_NAME, icon: ICON, badge: ICON };
  try {
    const cache = await caches.open(BRAND_CACHE);
    const hit = await cache.match(BRAND_URL);
    const fresh = fetch(BRAND_URL, { cache: 'no-store' })
      .then((res) => (res.ok ? cache.put(BRAND_URL, res.clone()).then(() => res) : null))
      .catch(() => null);
    const res = hit || await Promise.race([fresh, new Promise((r) => setTimeout(() => r(null), BRAND_WAIT_MS))]);
    if (!res) return fallback;
    const b = ((await res.clone().json()) || {}).data || {};
    if (!b.logo_url) return { ...fallback, name: b.name || DEFAULT_NAME };
    // Android draws the badge as a one-colour silhouette, so a full-colour logo would be a
    // blank square: with a brand logo the badge is left to the browser's own.
    return { name: b.name || DEFAULT_NAME, icon: b.logo_url, badge: undefined };
  } catch (_e) {
    return fallback;
  }
}

// Fill the cache while the app is open, so even the first push after an install is branded.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'opdesk:branding-changed') event.waitUntil(brand());
});

// --- Web Push: incoming-call wake + banner alerts ---------------------------
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_e) {
    data = { type: 'alert', title: '', body: event.data ? event.data.text() : '' };
  }

  if (data.type === 'incoming_call') {
    const caller = data.display_name || data.caller || '';
    event.waitUntil((async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        client.postMessage({ type: 'opdesk:incoming-call', payload: data });
      }
      // A visible app tab drives the ring UI itself; skip a duplicate OS notification.
      if (clientList.some((c) => c.visibilityState === 'visible')) return;
      const b = await brand();
      await self.registration.showNotification(caller || 'Incoming call', {
        body: caller ? 'Incoming call' : '',
        tag: data.call_id || CALL_TAG,
        renotify: true,
        requireInteraction: true,
        icon: b.icon,
        badge: b.badge,
        data,
        actions: [
          { action: 'answer', title: 'Answer' },
          { action: 'decline', title: 'Decline' },
        ],
      });
    })());
    return;
  }

  // Generic banner (missed call, etc.)
  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clientList) {
      client.postMessage({ type: 'opdesk:incoming-call', payload: data });
    }
    const b = await brand();
    await self.registration.showNotification(data.title || b.name, {
      body: data.body || '',
      icon: b.icon,
      badge: b.badge,
      data,
    });
  })());
});

// Rotated subscription — ask an open tab to re-subscribe and re-register (the
// re-subscribe endpoint needs the signed-in session, which only the app has).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: 'opdesk:resubscribe' });
    }
  })());
});

// Tapping a notification (or its Answer action) focuses an existing app tab, relaying the
// tap so the app re-registers SIP, or opens one. Decline just dismisses it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if (event.action === 'decline') return;

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const action = event.action === 'answer' ? 'answer' : 'open';
    for (const client of clientList) {
      if ('focus' in client) {
        client.postMessage({ type: 'opdesk:notification-action', action, payload: data });
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow('/');
  })());
});
