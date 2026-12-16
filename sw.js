// === ARQUIVO: sw.js ===

const CACHE_NAME = 'fin-cache-v5';

const ASSETS_TO_CACHE = [
    './',
    './index.html',
    './style.css',
    './reports.css',
    './site.webmanifest',
    './js/firebase-service.js',
    './js/toast-module.js',
    './js/payment-config.js',
    './js/category-groups.js',
    './js/category-manager.js',
    './js/budget.js',
    './js/extract.js',
    './js/reports.js',
    './js/budget-projector.js',
    './js/markdown-import.js',
    './js/script.js',
    './imagens/android-chrome-192x192.png',
    './imagens/android-chrome-512x512.png',
    './imagens/favicon-32x32.png',
    './imagens/favicon-16x16.png',
    './imagens/favicon.ico'
];

self.addEventListener('install', event => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS_TO_CACHE))
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(cacheNames =>
            Promise.all(
                cacheNames.map(cache => (cache !== CACHE_NAME ? caches.delete(cache) : null))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;
    if (!event.request.url.startsWith('http')) return;

    // Ignora chamadas contínuas do Firebase (Firestore e Auth)
    if (event.request.url.includes('firestore.googleapis.com') ||
        event.request.url.includes('identitytoolkit.googleapis.com')) {
        return;
    }

    const isSameOrigin = new URL(event.request.url).origin === self.location.origin;
    const isCodeAsset = isSameOrigin && (
        event.request.mode === 'navigate' ||
        event.request.destination === 'script' ||
        event.request.destination === 'style' ||
        event.request.destination === 'document'
    );

    if (isCodeAsset) {
        // Network-First para HTML/JS/CSS: garante versão coerente após deploy, com fallback offline
        event.respondWith(
            fetch(event.request)
                .then(networkResponse => {
                    if (networkResponse && networkResponse.ok) {
                        const clone = networkResponse.clone();
                        caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
                    }
                    return networkResponse;
                })
                .catch(() => caches.match(event.request, { ignoreSearch: true }))
        );
        return;
    }

    // Cache-First para imagens, ícones e manifest
    event.respondWith(
        caches.match(event.request, { ignoreSearch: true }).then(cached => cached || fetch(event.request))
    );
});
