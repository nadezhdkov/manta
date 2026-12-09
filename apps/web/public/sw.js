/* Manta's service worker (ADR 0012): the app shell works offline, and Web Push shows a notification.
 * It never caches /api/ or /code/ (live data, the editor), and it shows only the short text the daemon sent. */
const CACHE = "manta-shell-v1";
const SHELL = ["/", "/manifest.webmanifest", "/manta-logo.svg"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const live = (path) => path.startsWith("/api/") || path.startsWith("/code/");

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || live(url.pathname) || url.pathname === "/sw.js") return;

  if (req.mode === "navigate") {
    // The app's own routes: the network when it answers, the cached shell when it does not.
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("/", copy)); }
        return res;
      }).catch(() => caches.match("/").then((hit) => hit || new Response("Manta is offline.", { status: 503, headers: { "content-type": "text/plain" } }))),
    );
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    // Built files are named by content: a cached one never goes stale.
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  event.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then((hit) => hit || Response.error())));
});

self.addEventListener("push", (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = {}; }
  const text = (v, fallback) => (typeof v === "string" && v ? v.slice(0, 200) : fallback);
  event.waitUntil(self.registration.showNotification(text(m.title, "Manta"), {
    body: text(m.body, ""),
    tag: text(m.tag, "manta"),
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: typeof m.url === "string" && m.url.startsWith("/") && !m.url.startsWith("//") ? m.url : "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
    for (const w of wins) { if ("focus" in w) { w.navigate(url); return w.focus(); } }
    return self.clients.openWindow(url);
  }));
});
