/**
 * Sets up Chrome DevTools Protocol (Fetch domain) interception for a page.
 *
 *  - At Request  stage: abort cross-host top-level navigations (replaces the
 *                        old puppeteer-level `page.setRequestInterception`).
 *  - At Response stage: for Script resources whose URL matches the target
 *                        hostname, fetch the body, instrument it with istanbul,
 *                        and fulfill the request with the modified body.
 */

const chalk = require('chalk');

const infoColor  = chalk.bold.hex('#ff5f15');
const errorColor = chalk.bold.red;
const debugColor = chalk.gray;

/**
 * Decide whether `url` should be considered "in scope" for instrumentation.
 * A URL is in scope when its hostname matches one of the configured hostnames.
 */
function isSameHost(url, hostnames) {
    try {
        const parsed = new URL(url);
        if (parsed.protocol === 'javascript:') return true;
        return hostnames.includes(parsed.hostname);
    } catch (_) {
        return false;
    }
}

/**
 * Decide whether a response looks like JavaScript (by content-type header or
 * by URL extension).
 */
function looksLikeJs(url, responseHeaders) {
    const ct = (responseHeaders || []).find(h => h.name.toLowerCase() === 'content-type');
    if (ct && /(javascript|ecmascript|jsx?|mjs)/i.test(ct.value)) return true;
    try {
        const pathname = new URL(url).pathname;
        return /\.(m?js|cjs)(\.gz)?$/i.test(pathname);
    } catch (_) {
        return false;
    }
}

/**
 * Decide whether a URL, even though served as JS, should be skipped for
 * instrumentation. Dev servers like Vite wrap many non-JS assets (CSS, SFC
 * style blocks, svg, etc.) in tiny JS modules, and ship third-party code
 * under /node_modules/ or /@id/ / /@vite/ / /@fs/. Instrumenting these
 * balloons response sizes (measured: element-plus 2.2MB -> 9.7MB) and
 * produces noise, without contributing to meaningful coverage of the app
 * under test.
 */
function isExcluded(url, patterns) {
    if (!patterns || patterns.length === 0) return false;
    for (const re of patterns) {
        if (re.test(url)) return true;
    }
    return false;
}

/**
 * Attach a CDP-based request/response interceptor to a page.
 *
 * @param {import('puppeteer').Page} page
 * @param {{
 *   hostnames: string[],
 *   instrumenter: import('./instrumenter').JsInstrumenter,
 *   skipUrlPrefix?: string,
 *   restrictCrossHostNavigation?: boolean,
 *   allowCrossHostScripts?: boolean,
 *   blockCrossHostImages?: boolean,
 *   excludePatterns?: RegExp[],
 *   verbose?: boolean,
 * }} opts
 * @returns {Promise<{cdp: import('puppeteer').CDPSession, detach: () => Promise<void>}>}
 */
async function attachFetchInterceptor(page, opts) {
    const {
        hostnames,
        instrumenter,
        skipUrlPrefix,
        restrictCrossHostNavigation = true,
        allowCrossHostScripts = false,
        blockCrossHostImages = false,
        excludePatterns = [],
        verbose = false,
    } = opts;

    if (!Array.isArray(hostnames) || hostnames.length === 0) {
        throw new Error('attachFetchInterceptor: `hostnames` must be a non-empty array');
    }

    const cdp = await page.target().createCDPSession();

    // Intercept both stages:
    //  - `Request`   : needed for cross-host navigation abort + to let us ask
    //                  for the response body on Script responses.
    //  - `Response`  : where we rewrite the body for Scripts.
    const patterns = [
        { urlPattern: '*', requestStage: 'Request' },
        { urlPattern: '*', requestStage: 'Response', resourceType: 'Script' },
    ];

    await cdp.send('Fetch.enable', { patterns });

    const onPaused = async (event) => {
        const { requestId } = event;
        try {
            const isResponse = event.responseStatusCode !== undefined
                || event.responseErrorReason !== undefined;

            if (!isResponse) {
                return await handleRequestStage(cdp, event, {
                    hostnames,
                    restrictCrossHostNavigation,
                    allowCrossHostScripts,
                    blockCrossHostImages,
                    skipUrlPrefix,
                    verbose,
                });
            }
            return await handleResponseStage(cdp, event, {
                hostnames,
                instrumenter,
                skipUrlPrefix,
                excludePatterns,
                verbose,
            });
        } catch (err) {
            if (verbose) {
                console.warn(errorColor('[coverage] interceptor error:'), err.message);
            }
            // Best-effort recover: try to let the request proceed untouched.
            try { await cdp.send('Fetch.continueRequest', { requestId }); } catch (_) {}
        }
    };

    cdp.on('Fetch.requestPaused', onPaused);

    let detached = false;
    async function detach() {
        if (detached) return;
        detached = true;
        try { await cdp.send('Fetch.disable'); } catch (_) {}
        try { await cdp.detach(); } catch (_) {}
    }

    if (verbose) {
        console.log(infoColor('[coverage] Fetch interceptor attached for hosts:'), hostnames.join(', '));
    }

    return { cdp, detach };
}

async function handleRequestStage(cdp, event, ctx) {
    const { requestId, request, resourceType } = event;
    const {
        hostnames,
        restrictCrossHostNavigation,
        allowCrossHostScripts,
        blockCrossHostImages,
        skipUrlPrefix,
        verbose,
    } = ctx;

    // Never touch traffic to our own coverage sink.
    if (skipUrlPrefix && request.url.startsWith(skipUrlPrefix)) {
        return cdp.send('Fetch.continueRequest', { requestId });
    }

    // Cross-host policy (kept in sync with PageWrapper.restrictNavigationToSameHost):
    //   - Document (navigation): always aborted when restriction is enabled.
    //   - Script: aborted by default so unreachable external <script src>
    //     can't pin window.onload; user opt-in via `--allow-cross-host-scripts`.
    //   - Image: allowed by default; user opt-in via `--block-cross-host-images`.
    if (restrictCrossHostNavigation && !isSameHost(request.url, hostnames)) {
        const shouldAbort =
            resourceType === 'Document'
            || (resourceType === 'Script' && !allowCrossHostScripts)
            || (resourceType === 'Image' && blockCrossHostImages);
        if (shouldAbort) {
            if (verbose) {
                console.log(infoColor('[coverage] abort cross-host', resourceType, 'to'), request.url);
            }
            return cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
        }
    }

    return cdp.send('Fetch.continueRequest', { requestId });
}

async function handleResponseStage(cdp, event, ctx) {
    const { requestId, request, responseStatusCode, responseHeaders } = event;
    const { hostnames, instrumenter, skipUrlPrefix, excludePatterns, verbose } = ctx;

    // Never touch our coverage sink.
    if (skipUrlPrefix && request.url.startsWith(skipUrlPrefix)) {
        return cdp.send('Fetch.continueResponse', { requestId });
    }

    // Only instrument same-host JS.
    if (!isSameHost(request.url, hostnames)) {
        return cdp.send('Fetch.continueResponse', { requestId });
    }
    if (!looksLikeJs(request.url, responseHeaders)) {
        return cdp.send('Fetch.continueResponse', { requestId });
    }
    // Skip exclude-listed URLs (CSS-as-JS modules, /node_modules/*, /@vite/*, etc.).
    if (isExcluded(request.url, excludePatterns)) {
        if (verbose) {
            console.log(debugColor('[coverage] skip (excluded)'), request.url);
        }
        return cdp.send('Fetch.continueResponse', { requestId });
    }
    // Skip non-2xx responses (redirects, errors).
    if (typeof responseStatusCode !== 'number' || responseStatusCode < 200 || responseStatusCode >= 300) {
        return cdp.send('Fetch.continueResponse', { requestId });
    }

    let body, base64Encoded;
    try {
        const resp = await cdp.send('Fetch.getResponseBody', { requestId });
        body = resp.body;
        base64Encoded = resp.base64Encoded;
    } catch (err) {
        if (verbose) {
            console.warn(errorColor('[coverage] getResponseBody failed:'), request.url, err.message);
        }
        return cdp.send('Fetch.continueResponse', { requestId });
    }

    const source = base64Encoded
        ? Buffer.from(body, 'base64').toString('utf8')
        : body;

    // Chrome URLs with query strings are fine as filename identifiers in the
    // coverage map, but strip the query to keep reports readable.
    const filename = stripQuery(request.url);

    const instrumented = instrumenter.instrument(source, filename);
    if (!instrumented) {
        return cdp.send('Fetch.continueResponse', { requestId });
    }

    const newBody = Buffer.from(instrumented, 'utf8');
    const cleanedHeaders = (responseHeaders || []).filter(h => {
        const n = h.name.toLowerCase();
        return n !== 'content-length'
            && n !== 'content-encoding'
            && n !== 'content-security-policy'
            && n !== 'content-security-policy-report-only';
    });
    cleanedHeaders.push({ name: 'Content-Length', value: String(newBody.length) });

    if (verbose) {
        console.log(debugColor(`[coverage] instrumented ${filename} (${source.length} -> ${newBody.length} bytes)`));
    }

    return cdp.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: responseStatusCode,
        responseHeaders: cleanedHeaders,
        body: newBody.toString('base64'),
    });
}

function stripQuery(url) {
    const i = url.indexOf('?');
    return i >= 0 ? url.substring(0, i) : url;
}

module.exports = { attachFetchInterceptor, isSameHost, looksLikeJs, isExcluded };
