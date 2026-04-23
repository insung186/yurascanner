/**
 * Thin wrapper around istanbul-lib-instrument. Caches instrumented output
 * per URL so the same script is only processed once.
 */

const { createInstrumenter } = require('istanbul-lib-instrument');
const crypto = require('crypto');

const COVERAGE_VARIABLE = '__coverage__';

class JsInstrumenter {
    constructor() {
        this.instrumenter = createInstrumenter({
            coverageVariable: COVERAGE_VARIABLE,
            esModules: true,           // handle import/export syntax
            produceSourceMap: false,   // set true if you want sourcemap-backed reports
            autoWrap: false,
            preserveComments: true,
            compact: true,
        });
        this.cache = new Map();        // key: sha1(source) -> instrumented string
        this.stats = { instrumented: 0, cached: 0, failed: 0, skipped: 0 };
    }

    /**
     * Instrument a JS source string.
     * @param {string} source Raw JS
     * @param {string} filename Used as the "file" identifier in the coverage map
     * @returns {string|null} Instrumented source, or null on failure.
     */
    instrument(source, filename) {
        if (typeof source !== 'string' || source.length === 0) {
            this.stats.skipped++;
            return null;
        }
        const key = crypto.createHash('sha1').update(source).digest('hex');
        if (this.cache.has(key)) {
            this.stats.cached++;
            return this.cache.get(key);
        }
        try {
            const out = this.instrumenter.instrumentSync(source, filename);
            this.cache.set(key, out);
            this.stats.instrumented++;
            return out;
        } catch (err) {
            this.stats.failed++;
            console.warn(`[coverage] failed to instrument ${filename}: ${err.message}`);
            return null;
        }
    }

    getStats() {
        return { ...this.stats, cacheSize: this.cache.size };
    }
}

module.exports = { JsInstrumenter, COVERAGE_VARIABLE };
