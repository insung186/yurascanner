/**
 * Aggregates instrumented-coverage objects received from the browser and
 * writes the final merged coverage-final.json readable by `nyc report`.
 */

const libCoverage = require('istanbul-lib-coverage');
const fs = require('fs');
const path = require('path');

class CoverageCollector {
    constructor(outputDir) {
        this.data = {};
        this.outputDir = outputDir;
        this.received = 0;
        this.bytes = 0;
        if (!fs.existsSync(outputDir)) {
            fs.mkdirSync(outputDir, { recursive: true });
        }
    }

    /**
     * Merge a coverage object (the raw contents of window.__coverage__) into
     * the running coverage map.
     * @param {object} rawCoverage
     */
    add(rawCoverage) {
        if (!rawCoverage || typeof rawCoverage !== 'object') return;
        try {
            for (const [filename, fileCoverage] of Object.entries(rawCoverage)) {
                if (!fileCoverage || typeof fileCoverage !== 'object') continue;
                this.data[filename] = mergeFileCoverage(this.data[filename], fileCoverage);
            }
            this.received++;
        } catch (err) {
            console.warn('[coverage] merge failed:', err.message);
        }
    }

    /**
     * Persist merged coverage to disk.
     * @param {string} filename
     * @returns {string} Path of the written file.
     */
    save(filename = 'coverage-final.json') {
        const outPath = path.join(this.outputDir, filename);
        const payload = JSON.stringify(libCoverage.createCoverageMap(this.data).toJSON());
        fs.writeFileSync(outPath, payload);
        this.bytes = Buffer.byteLength(payload);
        return outPath;
    }

    summary() {
        const files = Object.keys(this.data || {}).length;
        return {
            filesCovered: files,
            beaconsReceived: this.received,
            lastSizeBytes: this.bytes,
        };
    }
}

function mergeFileCoverage(existing, incoming) {
    if (!existing) return clone(incoming);
    const merged = clone(existing);
    merged.path = merged.path || incoming.path;
    merged.statementMap = Object.assign({}, incoming.statementMap || {}, merged.statementMap || {});
    merged.fnMap = Object.assign({}, incoming.fnMap || {}, merged.fnMap || {});
    merged.branchMap = Object.assign({}, incoming.branchMap || {}, merged.branchMap || {});
    merged.s = mergeCounterMap(merged.s, incoming.s);
    merged.f = mergeCounterMap(merged.f, incoming.f);
    merged.b = mergeBranchCounterMap(merged.b, incoming.b);
    if (!merged.inputSourceMap && incoming.inputSourceMap) {
        merged.inputSourceMap = clone(incoming.inputSourceMap);
    }
    return merged;
}

function mergeCounterMap(existing = {}, incoming = {}) {
    const merged = Object.assign({}, existing);
    for (const [key, value] of Object.entries(incoming || {})) {
        merged[key] = Math.max(Number(merged[key] || 0), Number(value || 0));
    }
    return merged;
}

function mergeBranchCounterMap(existing = {}, incoming = {}) {
    const merged = clone(existing || {});
    for (const [key, values] of Object.entries(incoming || {})) {
        const current = Array.isArray(merged[key]) ? merged[key] : [];
        const next = Array.isArray(values) ? values : [];
        const size = Math.max(current.length, next.length);
        merged[key] = Array.from({ length: size }, (_, idx) => {
            return Math.max(Number(current[idx] || 0), Number(next[idx] || 0));
        });
    }
    return merged;
}

function clone(value) {
    return JSON.parse(JSON.stringify(value || {}));
}

module.exports = CoverageCollector;
