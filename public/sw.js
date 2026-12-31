// Cache simples: app e dados das linhas funcionam offline; GPS sempre tenta a rede primeiro.
const V = 'tnp-v4';
const SHELL = ['/', '/index.html', '/style.css', '/previsao.js', '/app.js', '/manifest.webmanifest', '/icon.svg',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== 'tnp-aviso').map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// Aviso de saída enviado pelo servidor
self.addEventListener('push', e => {
  let m; try { m = e.data.json(); } catch { m = { titulo: 'Tô no Ponto', texto: 'Veja seu ônibus no app.' }; }
  e.waitUntil(Promise.all([
    self.registration.showNotification(m.titulo, { body: m.texto, tag: 'saida', renotify: true, requireInteraction: true, icon: '/icon-192.png', vibrate: [400, 200, 400, 200, 400] }),
    caches.open('tnp-aviso').then(c => c.put('/avisado', new Response(m.id || ''))),
    self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ aviso: m })))
  ]));
});
// Tocar na notificação de saída abre o app
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs[0] ? cs[0].focus() : self.clients.openWindow('/')));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/') || u.hostname.includes('arcgisonline')) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const c = r.clone(); caches.open(V).then(ca => ca.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/index.html'))));
});
