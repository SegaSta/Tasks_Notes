const CACHE_NAME = 'md-tasker-v14';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});

self.addEventListener('push', (e) => {
  let payload = { title: 'MD Tasker', body: 'Напоминание о задаче', taskId: null };
  if (e.data) {
    try {
      const parsed = e.data.json();
      payload.title = parsed.title || payload.title;
      payload.body = parsed.body || payload.body;
      payload.taskId = parsed.taskId || null;
    } catch (_) {
      payload.body = e.data.text();
    }
  }
  e.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.taskId ? `push-${payload.taskId}` : 'md-tasker-push',
      data: { taskId: payload.taskId }
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const taskId = e.notification.data ? e.notification.data.taskId : null;

  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if (taskId) {
            client.postMessage({ type: 'OPEN_TASK', taskId });
          }
          return;
        }
      }
      const targetUrl = taskId ? `./index.html?openTask=${encodeURIComponent(taskId)}` : './index.html';
      return clients.openWindow(targetUrl);
    })
  );
});
