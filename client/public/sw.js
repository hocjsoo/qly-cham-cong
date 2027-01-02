// Service Worker for ET Office Portal PWA
// Use a standalone offline page so refreshes never depend on cached build chunks.

const OFFLINE_FALLBACK_HTML = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Mất kết nối mạng — Kiến trúc ET</title>
    <style>
      body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; box-sizing: border-box; }
      .card { max-width: 400px; width: 100%; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 24px; text-align: center; }
      h1 { font-size: 18px; margin: 12px 0 8px; }
      p { font-size: 14px; color: #94a3b8; line-height: 1.5; margin: 0 0 18px; }
      button { background: #6366f1; color: #fff; border: none; border-radius: 10px; padding: 10px 18px; font-size: 14px; font-weight: 700; cursor: pointer; }
    </style>
  </head>
  <body>
    <main class="card">
      <div style="font-size: 36px;">📡</div>
      <h1>Không có kết nối mạng</h1>
      <p>Vui lòng kiểm tra Wi-Fi hoặc dữ liệu di động rồi tải lại trang. Thao tác chấm công chỉ được xác nhận khi máy chủ phản hồi.</p>
      <button type="button" onclick="window.location.reload()">Thử lại</button>
    </main>
  </body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.delete('et-portal-static-v1'),
    self.clients.claim(),
  ]));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  event.respondWith(fetch(request).catch(() => new Response(OFFLINE_FALLBACK_HTML, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })));
});
