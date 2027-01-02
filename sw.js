/* Arabic Scrabble service worker — bump CACHE_VERSION on every deploy. */
const CACHE_VERSION = 'v599';
const SHELL_CACHE = `shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `runtime-${CACHE_VERSION}`;
const SCOPE = self.registration.scope; // works at the domain root or in a sub-folder

const SHELL_FILES = [
  './', 'manifest.webmanifest', 'favicon.ico', 'favicon.ico?v=2',
  'icon.svg', 'icon.svg?v=2', 'icon-v2-192.png', 'icon-v2-512.png',
  'icon-v2-maskable-192.png', 'icon-v2-maskable-512.png', 'apple-touch-icon-v2.png',
  'multiplayer.js?v=w11', 'multiplayer.css?v=w6', 'fire-border.js?v=m22',
  'heaven-hell.css?v=hh6',               // 13th theme: HEAVEN & HELL
  'chat.js?v=c3', 'chat.css?v=c3',   // live chat (loaded by multiplayer.js)
  'wordcheck.js?v=q12', 'words.bin',   // word list: every move is checked against it (also offline)
  'ruqaa-tiles.woff2',                 // Ruq'ah tile font (Andalusian theme, default)
  'ruqaa-tiles-regular.woff2',         // Ruq'ah regular (non-bold), pirate theme tile letters
  'kufi-tiles.woff2',                  // Kufi tile font (Andalusian theme option)
  'katibeh-tiles.woff2',               // Katibeh tile font (Andalusian theme option)
  'messiri-tiles.woff2',               // El Messiri tile font (Andalusian theme option)
  'mirza-tiles.woff2',                 // Mirza tile font (Andalusian theme option)
  'pirata-latin.woff2',                // Pirata One (Latin only), pirate theme headings
  'welcome-portrait.mp4', 'welcome-landscape.mp4',   // welcome video (with opening sound)
  'welcome-portrait-music.mp4', 'welcome-landscape-music.mp4',
  'welcome-portrait.jpg', 'welcome-landscape.jpg'
].map((p) => new URL(p, SCOPE).href);

const CORE = /^($|(multiplayer|chat|fire-border|wordcheck)\.(js|css)|heaven-hell\.css|words\.bin)/;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const add = (u) => cache.add(new Request(u, { cache: 'reload' }));
    // The game itself must arrive complete: if one of these fails, this version is not installed and the old one stays.
    const core = SHELL_FILES.filter((u) => CORE.test(u.slice(SCOPE.length)));
    await Promise.all(core.map(add));
    // Everything else: one missing file never blocks installation.
    await Promise.allSettled(SHELL_FILES.filter((u) => !core.includes(u)).map(add));
    // No skipWaiting here: the new version waits until the player taps "update" (or until the game is fully closed).
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== RUNTIME_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const CDN_HOSTS = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Online multiplayer: game state must always be live. Never cache the API (or the dev realtime endpoints).
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/dev/')) return;

  // Live Firebase API traffic is never cached.
  if (/(firestore|identitytoolkit|securetoken)\.googleapis\.com$/.test(url.hostname)) return;

  // Page loads: the saved page of THIS version, at once. A newer page arrives only with a newer service worker,
  // so the page and its files always match. Nothing saved: network, then offline message.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const shell = await caches.open(SHELL_CACHE);
      const saved = (await shell.match(new URL('./', SCOPE).href)) || (await caches.match(request, { ignoreSearch: true }));
      if (saved) return saved;
      return fetch(request).catch(() => new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } }));
    })());
    return;
  }

  if (url.origin !== self.location.origin && !CDN_HOSTS.includes(url.hostname)) return;

  // Video: iPhone / Safari asks for byte ranges and needs a 206 answer, also from the saved copy.
  if (url.origin === self.location.origin && url.pathname.endsWith('.mp4')) {
    event.respondWith((async () => {
      const saved = await caches.match(url.href);
      if (!saved) return fetch(request);
      const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
      if (!range) return saved;
      const data = await saved.arrayBuffer(), size = data.byteLength;
      const start = range[1] ? +range[1] : Math.max(0, size - +range[2]);
      const end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
      return new Response(data.slice(start, end + 1), { status: 206, headers: {
        'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) } });
    })());
    return;
  }

  // Same-origin files + CDN assets: cache first, refresh in the background.
  // Files saved at install belong to this version and are not refreshed behind its back.
  event.respondWith((async () => {
    const own = await (await caches.open(SHELL_CACHE)).match(request);
    if (own) return own;
    const cache = await caches.open(RUNTIME_CACHE);
    const cached = await cache.match(request);
    const network = fetch(request)
      .then((response) => {
        if (response && (response.ok || response.type === 'opaque')) cache.put(request, response.clone());
        return response;
      })
      .catch(() => cached);
    return cached || network;
  })());
});
