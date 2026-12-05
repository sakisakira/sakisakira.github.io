// Service Worker for Local-First ToDo PWA:
// - Versioned atomic precaching of all app shell assets (relative to registration scope)
// - Offline-first navigation and static asset serving
// - Strict pass-through for GitHub API (cross-origin), non-GET requests, and out-of-scope URLs
// - Safe update handover via SKIP_WAITING message

const CACHE_VERSION = "1.3.1";
const CACHE_PREFIX = "wpa-todo-app-v";
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./css/reset.css",
  "./css/app.css",
  "./js/main.js",
  "./js/domain/assets.js",
  "./js/domain/groups.js",
  "./js/domain/handover.js",
  "./js/domain/markdown.js",
  "./js/domain/merge.js",
  "./js/domain/recurrence.js",
  "./js/storage/db.js",
  "./js/storage/imagePipeline.js",
  "./js/storage/settings.js",
  "./js/storage/todoStore.js",
  "./js/sync/bootstrap.js",
  "./js/sync/githubClient.js",
  "./js/sync/syncEngine.js",
  "./js/sync/syncScheduler.js",
  "./js/ui/fallbackModal.js",
  "./js/ui/groupSidebar.js",
  "./js/ui/pointerReorder.js",
  "./js/ui/qrHandoverModal.js",
  "./js/ui/settingsModal.js",
  "./js/ui/taskList.js",
  "./js/vendor/qr/index.js",
  "./js/vendor/qr/decode.js",
];

/**
 * Determine whether a fetch request belongs to this PWA's cacheable static app shell.
 * Cross-origin calls (such as https://api.github.com), non-GET writes, and requests
 * outside the Service Worker scope are always bypassed.
 * @param {Request} request
 * @param {string} scope
 * @param {string} origin
 * @returns {boolean}
 */
function shouldHandleRequest(request, scope, origin) {
  if (!request || request.method !== "GET") {
    return false;
  }
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.origin !== origin) {
    return false;
  }
  if (!url.href.startsWith(scope)) {
    return false;
  }
  return true;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const scope = self.registration?.scope ?? `${self.location.origin}/`;
  if (!shouldHandleRequest(event.request, scope, self.location.origin)) {
    return;
  }

  if (event.request.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cachedIndex =
          (await cache.match("./index.html")) || (await cache.match(event.request));
        if (cachedIndex) {
          return cachedIndex;
        }
        try {
          return await fetch(event.request);
        } catch {
          return new Response("Offline", {
            status: 503,
            statusText: "Offline",
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        }
      }),
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      if (cached) {
        return cached;
      }
      const response = await fetch(event.request);
      if (response && response.ok && response.type === "basic") {
        void cache.put(event.request, response.clone());
      }
      return response;
    }),
  );
});
