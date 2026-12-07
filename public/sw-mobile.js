const CACHE_NAME = 'aura-mobile-v2';
const STATIC_ASSETS = [
    '/',
    '/mobile',
    '/offline.html',
    '/manifest-mobile.json',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
            )
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);
    // Authenticated responses and mobile API aliases must never survive logout.
    // A network failure stays a failure; an old user's cached body is not a fallback.
    if (req.method !== 'GET' || req.headers.has('Authorization')
      || url.pathname.startsWith('/api/')
      || url.pathname.startsWith('/mobile/')) {
        event.respondWith(fetch(req));
        return;
    }

    // Static: cache-first
    event.respondWith(
        caches.match(req).then((cached) => {
            if (cached) {return cached;}
            return fetch(req).then((res) => {
                if (res.ok) {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, clone));
                }
                return res;
            });
        })
    );
});

self.addEventListener('push', (event) => {
    let data = {};
    try { data = event.data ? JSON.parse(event.data.text()) : {}; } catch { /* ignore malformed payload */ }
    event.waitUntil(self.registration.showNotification(data.title || 'AURA CAFE', {
        body: data.body || 'Đơn hàng của bạn đã sẵn sàng!',
        icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
        data: { url: data.url || '/' },
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    let target = '/';
    try {
        const url = new URL(String(event.notification.data?.url || '/'), self.location.origin);
        if (url.origin === self.location.origin && !url.pathname.startsWith('//') && !url.pathname.startsWith('/\\')) {target = `${url.pathname}${url.search}${url.hash}`;}
    } catch { /* use same-origin fallback */ }
    event.waitUntil(self.clients.openWindow(target));
});

self.addEventListener('sync', (event) => {
    if (event.tag === 'sync-orders' || event.tag === 'sync-pending-orders') {
        event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
            clients.forEach((client) => client.postMessage({ type: 'FLUSH_OFFLINE_ORDERS' }));
        }));
    }
});

self.addEventListener('message', (event) => {
    if (event.data?.type === 'CLEAR_AUTH_CACHE') {
        event.waitUntil(caches.delete(CACHE_NAME));
    }
    if (event.data?.type === 'FLUSH_OFFLINE_ORDERS') {
        event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
            clients.forEach((client) => client.postMessage({ type: 'FLUSH_OFFLINE_ORDERS' }));
        }));
    }
});
