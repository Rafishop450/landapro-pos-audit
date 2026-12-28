'use strict';

const CACHE_NAME = 'retail-pos-shell-v4.4.3';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/retail.css',
  '/icons.js',
  '/thermal.js',
  '/app.js',
  '/retail.js',
  '/recovery.js',
  '/features.js',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon.ico',
  '/counter.webp'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache private API responses, SSE streams, or the live PWA manifest
  if (url.pathname.startsWith('/api/') || url.pathname === '/manifest.webmanifest') return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && (SHELL_ASSETS.includes(url.pathname) || url.pathname.startsWith('/uploads/'))) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => cached || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error()))
      )
  );
});
