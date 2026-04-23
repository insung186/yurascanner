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
 * @param {import('puppeteer').Browser} browser
 * @param {import('puppeteer').Page} page
 * @param {{
 *   startUrl: string,
 *   outputDir?: string,
 *   extraHostnames?: string[],
 *   restrictCrossHostNavigation?: boolean,
 *   port?: number,
 *   verbose?: boolean,
 * }} opts
 */
async function setupCoverage(browser, page, opts) {
    const {
        startUrl,
        outputDir = path.resolve(process.cwd(), '.nyc_output'),
        extraHostnames = [],
        restrictCrossHostNavigation = true,
        port = 9753,
        verbose = false,
    } = opts;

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
            verbose,
        });

        attached.set(p, { detach });

        // Clean up bookkeeping when the page is closed.
        p.once('close', () => { attached.delete(p); });
    }

    await attachToPage(page);

    // Persist coverage to disk.
    async function flushAndSave(filename = 'coverage-final.json') {
        // Try to grab whatever is currently in the live page(s) one last time
        // before we tear things down — sendBeacon on pagehide will have fired
        // at navigation boundaries but not when the process exits cleanly.
        for (const p of attached.keys()) {
            try {
                const cov = await p.evaluate((v) => {
                    try { return window[v]; } catch (_) { return undefined; }
                }, COVERAGE_VARIABLE);
                if (cov) collector.add(cov);
            } catch (_) { /* page may already be gone */ }
        }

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
        flushAndSave,
        teardown,
        get collector() { return collector; },
        get instrumenter() { return instrumenter; },
        get hostnames() { return hostnames; },
        get endpoint() { return endpoint; },
    };
}

module.exports = { setupCoverage };
