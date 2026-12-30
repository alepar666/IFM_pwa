const CACHE_NAME = `ifm-cache-1798667013379`;
const BASE_PATH = self.location.pathname.replace(/\/[^\/]*$/, '/');
const SERVER_ERROR_STATUSES = [403, 404, 500];

function getErrorMessage(status) {
    if (status === 403) return 'Mothership denied access. Please retry later.';
    if (status === 404) return 'Mothership could not be located. Please retry later.';
    if (status === 500) return 'Mothership experiencing technical difficulties. Help is on the way. Please retry later.';
    return 'Mothership unreachable. Please retry later.';
}

function buildErrorResponse(status) {
    const message = getErrorMessage(status);
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Intergalactic FM</title>
  <style>
    body{background:black;color:red;font-family:monospace;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:1rem;box-sizing:border-box;}
    p{font-size:1.1rem;line-height:1.6;max-width:480px;}
  </style>
</head>
<body><p>${message}</p></body>
</html>`;
    return new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
    });
}

const PRECACHE_ASSETS = [
    `${BASE_PATH}`,
    `${BASE_PATH}index.html`,
    `${BASE_PATH}css/index.css`,
    `${BASE_PATH}js/constants.js`,
    `${BASE_PATH}js/index.js`,
    `${BASE_PATH}js/audio.js`,
    `${BASE_PATH}js/stations.js`,
    `${BASE_PATH}img/favicon.ico`,
    `${BASE_PATH}img/logo.png`,
    `${BASE_PATH}img/cbs.png`,
    `${BASE_PATH}img/df.png`,
    `${BASE_PATH}img/tdm.png`,
    `${BASE_PATH}manifest.json`
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(PRECACHE_ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(
                keys
                    .filter(key => key !== CACHE_NAME)
                    .map(key => caches.delete(key))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

function isInScope(pathname) {
    return pathname.startsWith(BASE_PATH);
}

self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    const pathname = url.pathname;

    if (!isInScope(pathname)) return;

    if (
        pathname === `${BASE_PATH}` ||
        pathname === `${BASE_PATH}index.html` ||
        pathname.endsWith('manifest.json') ||
        pathname.endsWith('version.json') ||
        pathname.endsWith('favicon.ico')
    ) {
        event.respondWith(
            fetch(event.request, { cache: 'no-store' })
                .then(response => {
                    if (response && response.ok) {
                        const clone = response.clone();
                        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
                        return response;
                    }
                    if (response && SERVER_ERROR_STATUSES.includes(response.status)) {
                        return buildErrorResponse(response.status);
                    }
                    return response;
                })
                .catch(() => caches.match(event.request))
        );
        return;
    }

    if (pathname.startsWith(`${BASE_PATH}js/`) || pathname.startsWith(`${BASE_PATH}css/`)) {
        event.respondWith(
            fetch(event.request, { cache: 'no-store' })
                .then(response => {
                    if (response && response.ok) {
                        const clone = response.clone();
                        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
                    }
                    return response;
                })
                .catch(() => caches.match(event.request))
        );
        return;
    }

    if (pathname.startsWith(`${BASE_PATH}img/`)) {
        event.respondWith(
            caches.match(event.request).then(cached => {
                if (cached) return cached;
                return fetch(event.request).then(response => {
                    if (response && response.ok) {
                        const clone = response.clone();
                        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
                    }
                    return response;
                });
            })
        );
        return;
    }

    event.respondWith(
        fetch(event.request).catch(() => caches.match(event.request))
    );
});
