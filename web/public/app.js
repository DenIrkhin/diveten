// Registers the service worker that keeps opened pages for offline viewing. A failed attempt
// (an expired Access session, a private window) changes nothing on the page; the next load retries.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}
