// No-Cache Service Worker: purges CodeFID's own legacy caches and lets the browser
// fetch the UI directly from GitHub Pages without SW interception errors.
// Cache Storage is shared by every PWA on the same domain: never delete unknown caches.
const LEGACY_CACHES = ['codefid-tablet-ide-v1', 'visualfidcodingapp-v2'];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all(LEGACY_CACHES.map((key) => caches.delete(key)))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', () => {
  // Pass through directly to network without caching
});
