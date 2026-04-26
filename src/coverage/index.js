/**
 * High-level entry point.
 *
 *   const cov = await setupCoverage(browser, page, { startUrl, outputDir });
 *   ...crawl...
 *   await cov.attachToPage(newPage);    // when YuraScanner recreates a page
 *   ...
 *   await cov.flushAndSave();           // at the end
 */

const path = require('path');
const fs = require('fs');
const chalk = require('chalk');

const { JsInstrumenter, COVERAGE_VARIABLE } = require('./instrumenter');
const CoverageCollector = require('./collector');
const { startCoverageServer, ENDPOINT_PATH } = require('./server');
const { attachFetchInterceptor } = require('./interceptor');
const { buildClientSnippet } = require('./client-snippet');

const infoColor = chalk.bold.hex('#ff5f15');

/**
 * URLs that our CDP interceptor should never instrument, even when they come
 * back with a JavaScript Content-Type. Keeping this short and conservative:
 * it should only exclude things that are clearly *not* application code.
 *
 *  - `**\/.css / .scss / .sass / .less` etc. — Vite wraps CSS imports into
 *     tiny JS modules (`export default "...css..."`), but they are not logic
 *     and instrumenting them bloats responses dramatically.
 *  - Vue SFC `<style>` blocks served as `?vue&type=style&...` JS modules.
 *  - `/node_modules/**` — third-party code; shouldn't count towards app
 *     coverage, and the pre-bundled chunks Vite ships here (element-plus,
 *     axios, etc.) can grow 3-5× when instrumented.
 *  - `/@vite/*`, `/@id/*`, `/@fs/*` — Vite's own infrastructure modules.
 */
const DEFAULT_EXCLUDE_PATTERNS = [
    /\.(css|scss|sass|less|styl|stylus)(\?.*)?$/i,
    /\.vue\?[^#]*\btype=style\b/i,
    /\/node_modules\//,
    /\/@vite\//,
    /\/@id\//,
    /\/@fs\//,
];

/**
 * @param {import('puppeteer').Browser} browser
 * @param {import('puppeteer').Page} page
 * @param {{
 *   startUrl: string,
 *   outputDir?: string,
 *   extraHostnames?: string[],
 *   restrictCrossHostNavigation?: boolean,
 *   allowCrossHostScripts?: boolean,
 *   blockCrossHostImages?: boolean,
 *   port?: number,
 *   verbose?: boolean,
 *   excludePatterns?: RegExp[],
 *   extraExcludePatterns?: RegExp[],
 * }} opts
 */
async function setupCoverage(browser, page, opts) {
    const {
        startUrl,
        outputDir = path.resolve(process.cwd(), '.nyc_output'),
        extraHostnames = [],
        restrictCrossHostNavigation = true,
        allowCrossHostScripts = false,
        blockCrossHostImages = false,
        port = 9753,
        verbose = false,
        // If caller passes `excludePatterns`, they REPLACE the defaults.
        // If caller passes `extraExcludePatterns`, they are APPENDED to defaults.
        excludePatterns = null,
        extraExcludePatterns = [],
    } = opts;

    const effectiveExcludePatterns = (excludePatterns || DEFAULT_EXCLUDE_PATTERNS)
        .concat(extraExcludePatterns);

    const hostnames = Array.from(new Set([new URL(startUrl).hostname, ...extraHostnames]));

    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    const instrumenter = new JsInstrumenter();
    const collector = new CoverageCollector(outputDir);

    const { server, url: endpoint } = await startCoverageServer(collector, { port });
    const skipUrlPrefix = endpoint.substring(0, endpoint.length - ENDPOINT_PATH.length);
    const clientSnippet = buildClientSnippet(endpoint, COVERAGE_VARIABLE);

    console.log(infoColor(
        `[coverage] enabled for hosts [${hostnames.join(', ')}] ` +
        `-> endpoint ${endpoint}, output dir ${outputDir}`
    ));
    if (verbose) {
        console.log(infoColor(
            `[coverage] exclude patterns (${effectiveExcludePatterns.length}): ` +
            effectiveExcludePatterns.map(r => r.toString()).join('  ')
        ));
    }

    // Per-page interceptor registry so we can clean them up later.
    const attached = new Map(); // page -> { detach }

    async function attachToPage(p) {
        if (!p || attached.has(p)) return;

        // Inject the coverage-reporter snippet into every new document.
        await p.evaluateOnNewDocument(clientSnippet);

        // Attach CDP Fetch interceptor.
        const { detach } = await attachFetchInterceptor(p, {
            hostnames,
            instrumenter,
            skipUrlPrefix,
            restrictCrossHostNavigation,
            allowCrossHostScripts,
            blockCrossHostImages,
            excludePatterns: effectiveExcludePatterns,
            verbose,
        });

        attached.set(p, { detach });

        // Clean up bookkeeping when the page is closed.
        p.once('close', () => { attached.delete(p); });
    }

    await attachToPage(page);

    async function flushFromPages() {
        for (const p of attached.keys()) {
            try {
                if (typeof p.isClosed === 'function' && p.isClosed()) continue;
                const cov = await p.evaluate((v) => {
                    try { return window[v]; } catch (_) { return undefined; }
                }, COVERAGE_VARIABLE);
                if (cov) collector.add(cov);
            } catch (_) {}
        }
    }

    // Persist coverage to disk.
    async function flushAndSave(filename = 'coverage-final.json') {
        // Try to grab whatever is currently in the live page(s) one last time
        // before we tear things down — sendBeacon on pagehide will have fired
        // at navigation boundaries but not when the process exits cleanly.
        await flushFromPages();

        const outPath = collector.save(filename);
        const sum = collector.summary();
        const stats = instrumenter.getStats();
        console.log(infoColor(
            `[coverage] saved ${outPath} ` +
            `(files=${sum.filesCovered}, beacons=${sum.beaconsReceived}, ` +
            `bytes=${sum.lastSizeBytes}, instrumented=${stats.instrumented}, ` +
            `cached=${stats.cached}, failed=${stats.failed})`
        ));
        return outPath;
    }

    async function teardown() {
        for (const { detach } of attached.values()) {
            await detach().catch(() => {});
        }
        attached.clear();
        await new Promise((resolve) => server.close(resolve));
    }

    return {
        attachToPage,
        flushFromPages,
        flushAndSave,
        teardown,
        get collector() { return collector; },
        get instrumenter() { return instrumenter; },
        get hostnames() { return hostnames; },
        get endpoint() { return endpoint; },
    };
}

module.exports = { setupCoverage, DEFAULT_EXCLUDE_PATTERNS };
