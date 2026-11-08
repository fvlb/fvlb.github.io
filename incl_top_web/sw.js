// Offline cache for field work: fresh from the network when online,
// served from cache when offline (network-first, cache fallback) - so
// updates propagate immediately and offline use still works.
var CACHE = 'inclweb-v5';
var ASSETS = [
  './',
  'index.html',
  'css/app.css',
  'js/calc-wasm.js',
  'js/protocol.js',
  'js/avg.js',
  'js/colors.js',
  'js/mockdevice.js',
  'js/serial.js',
  'js/ble.js',
  'js/xlsio.js',
  'js/calc.js',
  'js/app.js',
  'vendor/xlsx.full.min.js',
  'vendor/LICENSE-xlsx',
  'manifest.json',
  'favicon.ico',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'help.pdf'
];

self.addEventListener('install', function (ev) {
  ev.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (ev) {
  ev.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (ev) {
  if (ev.request.method !== 'GET') return;
  var url = new URL(ev.request.url);
  if (url.origin !== self.location.origin) return;
  ev.respondWith(
    fetch(ev.request).then(function (res) {
      if (res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(ev.request, copy); });
      }
      return res;
    }).catch(function () {
      // offline: cache first, index.html as the last resort
      return caches.match(ev.request).then(function (hit) {
        return hit || caches.match('index.html');
      });
    })
  );
});
