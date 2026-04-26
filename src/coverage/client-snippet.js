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
    const FETCH_BATCH_BYTES = 512 * 1024;
    const BEACON_BATCH_BYTES = 60 * 1024;
    if (window.__ys_coverage_installed__) return;
    window.__ys_coverage_installed__ = true;
    const sentSignatures = new Map();

    function getCov() {
        try { return window[VAR]; } catch (_) { return undefined; }
    }

    function signature(fileCoverage) {
        try {
            return JSON.stringify({
                s: fileCoverage && fileCoverage.s,
                f: fileCoverage && fileCoverage.f,
                b: fileCoverage && fileCoverage.b,
            });
        } catch (_) {
            return String(Date.now());
        }
    }

    function changedEntries(force) {
        const cov = getCov();
        if (!cov || typeof cov !== 'object') return [];
        const entries = [];
        for (const key of Object.keys(cov)) {
            const fileCoverage = cov[key];
            const sig = signature(fileCoverage);
            if (force || sentSignatures.get(key) !== sig) {
                entries.push([key, fileCoverage, sig]);
            }
        }
        return entries;
    }

    function byteLength(value) {
        try { return new Blob([value]).size; } catch (_) { return value.length; }
    }

    function batches(entries, maxBytes) {
        const result = [];
        let current = {};
        let currentMeta = [];
        for (const entry of entries) {
            const key = entry[0];
            const fileCoverage = entry[1];
            let candidate = Object.assign({}, current, { [key]: fileCoverage });
            let body = JSON.stringify(candidate);
            if (currentMeta.length > 0 && byteLength(body) > maxBytes) {
                result.push({ body: JSON.stringify(current), meta: currentMeta });
                current = { [key]: fileCoverage };
                currentMeta = [entry];
                continue;
            }
            current = candidate;
            currentMeta.push(entry);
        }
        if (currentMeta.length > 0) {
            result.push({ body: JSON.stringify(current), meta: currentMeta });
        }
        return result;
    }

    function markSent(meta) {
        for (const entry of meta) {
            sentSignatures.set(entry[0], entry[2]);
        }
    }

    function sendBeaconFlush(force) {
        const entries = changedEntries(force);
        if (entries.length === 0) return 0;
        let sent = 0;
        for (const batch of batches(entries, BEACON_BATCH_BYTES)) {
            const blob = new Blob([batch.body], { type: 'text/plain;charset=UTF-8' });
            let ok = false;
            try {
                ok = !!(navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, blob));
            } catch (_) {}
            if (ok) {
                sent++;
            }
        }
        return sent;
    }

    async function sendFetchFlush(force) {
        const entries = changedEntries(force);
        if (entries.length === 0) return { sent: 0 };
        let sent = 0;
        for (const batch of batches(entries, FETCH_BATCH_BYTES)) {
            const response = await fetch(ENDPOINT, {
                method: 'POST',
                mode: 'cors',
                headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
                body: batch.body,
            });
            if (!response.ok) {
                throw new Error('coverage upload failed: HTTP ' + response.status);
            }
            sent++;
            markSent(batch.meta);
        }
        return { sent };
    }

    window.__ys_flush_coverage__ = function(force) {
        try {
            return sendFetchFlush(!!force);
        } catch (err) {
            window.__ys_coverage_last_error__ = err && err.message || String(err);
            return Promise.resolve({ sent: 0, error: window.__ys_coverage_last_error__ });
        }
    };

    // Flush on navigation / tab hide / unload.
    window.addEventListener('pagehide', () => sendBeaconFlush(false), { capture: true });
    window.addEventListener('beforeunload', () => sendBeaconFlush(false), { capture: true });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') sendBeaconFlush(false);
    }, { capture: true });

    // Periodic flush so long-lived pages do not lose data.
    setInterval(() => {
        window.__ys_flush_coverage__(false).catch((err) => {
            window.__ys_coverage_last_error__ = err && err.message || String(err);
        });
    }, FLUSH_MS);
})();`;
}

module.exports = { buildClientSnippet };
