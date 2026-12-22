// Wealth Builders Circle service worker.
// Bump VERSION whenever you upload changed files, so phones pick up the update.
const VERSION = 'wbc-v10';
const SHELL = [
  './',
  './index.html',
  './config.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Firebase data and sign-in traffic is never cached here: Firestore keeps its own offline copy.
const NEVER = /(firestore|identitytoolkit|securetoken|firebaseinstallations)\.googleapis\.com$/;
const STATIC_HOSTS = /(^|\.)(gstatic\.com|fonts\.googleapis\.com)$/;

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (NEVER.test(url.hostname)) return;
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !STATIC_HOSTS.test(url.hostname)) return;

  // The page and config: network first, so updates show straight away when online.
  if (req.mode === 'navigate' || (sameOrigin && url.pathname.endsWith('config.js'))) {
    e.respondWith(
      fetch(req)
        .then(res => { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); return res; })
        .catch(() => caches.match(req).then(m => m || caches.match('./index.html')))
    );
    return;
  }

  // Icons, fonts and the Firebase SDK: cache first, refresh in the background.
  e.respondWith(
    caches.match(req).then(cached => {
      const net = fetch(req).then(res => {
        if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});
