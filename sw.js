/* 언제모여 — 서비스워커
   하는 일: 앱 껍데기(화면 파일·아이콘)를 캐시에 두어 홈 화면 앱처럼 바로 뜨고,
            인터넷이 없어도 화면 자체는 열리게 한다.
   하지 않는 일: 약속 데이터는 캐시하지 않는다(Firebase가 직접 주고받음).
   알림: 모두 응답하면 Worker가 보내는 푸시를 받아 띄운다. */

const VERSION = 'promise-v3';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      // 하나라도 실패하면 설치가 통째로 실패하므로 개별로 담는다
      .then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 다른 도메인(Firebase·구글 폰트·SheetJS)은 건드리지 않는다
  if (url.origin !== self.location.origin) return;

  // 화면 열기: 새 버전이 있으면 그걸 쓰고, 인터넷이 없으면 캐시로
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put('./index.html', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./index.html').then(r => r || caches.match('./')))
    );
    return;
  }

  // 나머지(아이콘 등): 캐시 먼저, 없으면 받아서 캐시에 넣기
  e.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }))
  );
});

/* ---- 알림 ----
   모두 응답하면 worker/notify.js가 보낸다. 내용은 그때그때 다르므로 본문에 실려 온다 */
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; }
  catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || '언제모여', {
    body : d.body || '모두 응답했어요',
    icon : './icon-192.png',
    badge: './icon-192.png',
    // 같은 방 알림은 쌓이지 않고 덮어쓴다
    tag  : d.tag || 'promise',
    data : { url: d.url || './' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    // 이미 열려 있는 창이 있으면 그 창을 쓴다
    for (const c of list) if ('focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
