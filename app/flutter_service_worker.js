'use strict';

// Offline service worker for the DaneshjooYar PWA.
//
// Flutter 3.47 no longer generates a caching worker: it writes a tiny
// `flutter_service_worker.js` that unregisters itself, and its loader does not
// register anything either. The web build step therefore copies this file over
// `build/web/flutter_service_worker.js`, writes `pwa-assets.json` (a build
// version plus every bundle file) and `web/index.html` registers it.
//
// Strategy:
//   * install: download the whole bundle listed in `pwa-assets.json`, then drop
//     entries that the new build no longer ships
//   * navigations: network-first, cached `index.html` as the offline fallback
//   * assets: cache-first, refreshed in the background (stale-while-revalidate)
//   * activate: take over open clients and remove caches from older layouts
//
// The cache name is a constant on purpose: a service worker is often started
// fresh just to handle one fetch event, so nothing may rely on state that only
// the install handler had. Build freshness comes from re-downloading every file
// and pruning the cache on install, not from switching cache names.

const ASSET_LIST = 'pwa-assets.json';
const CACHE_NAME = 'daneshjooyar-web-v1';
const CACHE_PREFIX = 'daneshjooyar-web-';

const scopeUrl = (path) => new URL(path, self.registration.scope).href;

async function readAssetList() {
  const response = await fetch(ASSET_LIST, { cache: 'no-store' });
  if (!response.ok) throw new Error(`pwa-assets.json: HTTP ${response.status}`);
  const manifest = await response.json();
  // Older builds wrote a bare array; accept both shapes.
  if (Array.isArray(manifest)) return { version: 'legacy', files: manifest };
  return { version: manifest.version || 'legacy', files: manifest.files || [] };
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const { version, files } = await readAssetList();
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(files);
        // Drop files that this build no longer ships (hashed names change on
        // every release), keeping the cache close to one bundle in size.
        const wanted = new Set(files.map((file) => scopeUrl(file)));
        const keys = await cache.keys();
        await Promise.all(
          keys
            .filter((request) => !wanted.has(request.url))
            .map((request) => cache.delete(request)),
        );
        console.info(`Daneshjooyar PWA: cached ${files.length} files (${version})`);
      } catch (error) {
        // A failed pre-cache must not block activation; the fetch handler
        // fills the cache at runtime instead.
        console.warn('Daneshjooyar PWA pre-cache failed:', error);
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Keep this cache plus anything unrelated to the app; drop earlier cache
      // layouts (for example the versioned names used by the first release).
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith(`/${ASSET_LIST}`)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const fresh = await fetch(request);
          if (fresh.ok) cache.put(request, fresh.clone());
          return fresh;
        } catch (error) {
          return (
            (await cache.match(request)) ||
            (await cache.match(scopeUrl('index.html'))) ||
            Response.error()
          );
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: true });
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => null);
      return cached || (await network) || Response.error();
    })(),
  );
});

// Reminders and alarms are shown through `registration.showNotification`, so
// tapping one must bring the installed app forward instead of opening a second
// window at the site root.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow(scopeUrl('index.html'));
    })(),
  );
});
