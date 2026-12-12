// Network first, so updates show up right away; the cached copy is only used offline.
// Keep VERSION in sync with APP_VERSION in js/core.js (scripts/release.sh does both).
const VERSION = "1.4.0";
const CACHE = "tj-shell-" + VERSION;
const JS = ["core", "storage", "plan", "analyze", "engine", "fib", "patterns", "backtest", "lab", "review", "settings", "admin", "accounts", "journal", "forms", "app"];
const SHELL = [
  "./",
  "index.html",
  "css/app.css",
  ...JS.map(n => "js/" + n + ".js"),
  "config.js",
  "supabase.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
];
self.addEventListener("install", e => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", e => {
  e.waitUntil(
    caches
      .keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" })
      .then(r => {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return r;
      })
      // offline: the cached copy; the app itself only for a page load (a data file answered with index.html reads as
      // "<!doctype is not valid JSON")
      .catch(() => caches.match(e.request).then(r => r || (e.request.mode === "navigate" ? caches.match("index.html") : Response.error())))
  );
});
