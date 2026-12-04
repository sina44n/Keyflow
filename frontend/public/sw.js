/**
 * KEYFLOW Minimal PWA Service Worker (v2-fox-pwa)
 * ==============================================
 * Registers cleanly at root scope without intercepting or caching authenticated
 * API responses, Clerk auth endpoints, OAuth callbacks, or private account data.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith('keyflow-'))
            .map((key) => caches.delete(key))
        );
      }
      await self.clients.claim();
    })()
  );
});
