// Service worker for Taktma.
// Its only job is notifications: Chrome on Android refuses `new Notification()` from a page and
// only shows notifications sent through a service worker. It does not cache or intercept requests.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

// Clicking a notification brings the Taktma tab to the front, or opens it if it was closed.
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
      for (const win of windows) if ("focus" in win) return win.focus();
      return self.clients.openWindow("./");
    })
  );
});
