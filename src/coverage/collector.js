/**
 * Aggregates instrumented-coverage objects received from the browser and
 * writes the final merged coverage-final.json readable by `nyc report`.
 */

const libCoverage = require('istanbul-lib-coverage');
const fs = require('fs');
const path = require('path');

class CoverageCollector {
    constructor(outputDir) {
        this.map = libCoverage.createCoverageMap({});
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
            this.map.merge(rawCoverage);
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
        const payload = JSON.stringify(this.map.toJSON());
        fs.writeFileSync(outPath, payload);
        this.bytes = Buffer.byteLength(payload);
        return outPath;
    }

    summary() {
        const files = Object.keys(this.map.data || {}).length;
        return {
            filesCovered: files,
            beaconsReceived: this.received,
            lastSizeBytes: this.bytes,
        };
    }
}

module.exports = CoverageCollector;
