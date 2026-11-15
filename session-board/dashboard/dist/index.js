// Placeholder for the web dashboard: session-board's UI lives in the desktop app (desktop/plugin.js).
(function () {
  if (window.__HERMES_PLUGINS__ && typeof window.__HERMES_PLUGINS__.register === "function") {
    window.__HERMES_PLUGINS__.register("session-board", function () { return null; });
  }
})();
