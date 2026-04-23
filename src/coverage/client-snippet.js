/**
 * Returns a self-executing JS string to be injected into every new document.
 * The snippet ships `window.__coverage__` to the local coverage server via
 * `navigator.sendBeacon` on page hide / unload, and also via `fetch` on an
 * interval in case the user stays on the same page for a long time.
 *
 * @param {string} endpoint Absolute URL of the coverage endpoint, e.g.
 *                          http://127.0.0.1:9753/__coverage__
 * @param {string} coverageVariable Global var that istanbul writes to.
 * @param {number} flushIntervalMs Periodic flush interval.
 */
function buildClientSnippet(endpoint, coverageVariable = '__coverage__', flushIntervalMs = 4000) {
    return `(() => {
    const ENDPOINT = ${JSON.stringify(endpoint)};
    const VAR = ${JSON.stringify(coverageVariable)};
    const FLUSH_MS = ${flushIntervalMs};
    if (window.__ys_coverage_installed__) return;
    window.__ys_coverage_installed__ = true;

    function getCov() {
        try { return window[VAR]; } catch (_) { return undefined; }
    }

    function serialize(cov) {
        try { return JSON.stringify(cov); } catch (_) { return null; }
    }

    function sendBeacon() {
        const cov = getCov();
        if (!cov) return;
        const body = serialize(cov);
        if (!body) return;
        try {
            // Use a CORS-safelisted content-type ('text/plain') so the request
            // qualifies as a "simple" CORS request and the browser does NOT
            // issue a preflight OPTIONS. sendBeacon() has no way to perform a
            // preflight, so any non-safelisted type would make the beacon
            // fail silently. The server treats the body as raw JSON anyway.
            const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
            if (navigator.sendBeacon) navigator.sendBeacon(ENDPOINT, blob);
        } catch (_) {}
    }

    function sendFetch() {
        const cov = getCov();
        if (!cov) return;
        const body = serialize(cov);
        if (!body) return;
        try {
            fetch(ENDPOINT, {
                method: 'POST',
                mode: 'no-cors',
                keepalive: true,
                // Same 'simple request' constraint as sendBeacon, so this
                // never triggers a preflight either.
                headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
                body: body,
            }).catch(() => {});
        } catch (_) {}
    }

    // Flush on navigation / tab hide / unload.
    window.addEventListener('pagehide', sendBeacon, { capture: true });
    window.addEventListener('beforeunload', sendBeacon, { capture: true });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') sendBeacon();
    }, { capture: true });

    // Periodic flush so long-lived pages do not lose data.
    setInterval(sendFetch, FLUSH_MS);
})();`;
}

module.exports = { buildClientSnippet };
