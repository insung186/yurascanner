#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const libCoverage = require('istanbul-lib-coverage');

const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');
const PROJECT_ROOT = path.resolve(__dirname, '../..');

const TARGETS = {
    'shiyi-admin': {
        name: 'shiyi-admin',
        coverageFile: path.join(PROJECT_ROOT, '.nyc_output-shiyi-admin/coverage-final.json'),
        sourceRoot: path.join(WORKSPACE_ROOT, 'cve/shiyi-blog/blog-admin/src'),
        urlPrefixes: ['http://localhost:3000/src/', 'http://127.0.0.1:3000/src/', '/src/'],
        extensions: ['.vue', '.ts'],
        exclude: [/\.d\.ts$/i, /auto-imports\.d\.ts$/i],
    },
    'shiyi-front': {
        name: 'shiyi-front',
        coverageFile: path.join(PROJECT_ROOT, '.nyc_output-shiyi-front/coverage-final.json'),
        sourceRoot: path.join(WORKSPACE_ROOT, 'cve/shiyi-blog/blog-web/src'),
        urlPrefixes: ['http://localhost:3001/src/', 'http://127.0.0.1:3001/src/', '/src/'],
        extensions: ['.vue', '.js', '.json'],
        exclude: [],
    },
    'novel-admin': {
        name: 'novel-admin',
        coverageFile: path.join(PROJECT_ROOT, '.nyc_output-novel-admin/coverage-final.json'),
        sourceRoot: path.join(WORKSPACE_ROOT, 'cve/novel-plus/novel-admin/src/main/resources/static'),
        urlPrefixes: ['http://localhost:8088/', 'http://127.0.0.1:8088/', '/'],
        extensions: ['.js'],
        include: [/^js\//i, /^layuimini\/js\/lay-config\.js$/i],
        exclude: [
            /\.min\.js$/i,
            /^js\/layui\.js$/i,
            /^js\/jquery/i,
            /^js\/bootstrap/i,
            /^js\/vue/i,
            /^js\/plugins\//i,
            /^js\/lay\//i,
            /^layuimini\/lib\//i,
            /^layuimini\/js\/lay-module\//i,
            /^wangEditor\//i,
        ],
    },
    'novel-front': {
        name: 'novel-front',
        coverageFile: path.join(PROJECT_ROOT, '.nyc_output-novel-front/coverage-final.json'),
        sourceRoot: path.join(WORKSPACE_ROOT, 'cve/novel-plus/novel-front/src/main/resources/static'),
        urlPrefixes: ['http://localhost:8083/', 'http://127.0.0.1:8083/', '/'],
        extensions: ['.js'],
        include: [/^javascript\//i, /^mobile\/js\//i],
        exclude: [
            /\.min\.js$/i,
            /jquery/i,
            /easyui/i,
            /^layui\//i,
            /^wangEditor\//i,
        ],
    },
};

function main() {
    const opts = parseArgs(process.argv.slice(2));
    const selected = opts.target === 'all'
        ? Object.keys(TARGETS)
        : opts.target.split(',').map((x) => x.trim()).filter(Boolean);

    const summaries = [];
    for (const name of selected) {
        if (!TARGETS[name]) {
            throw new Error(`unknown target ${JSON.stringify(name)}; valid targets: ${Object.keys(TARGETS).join(', ')}`);
        }
        summaries.push(summarizeTarget(resolveTarget(TARGETS[name], opts)));
    }

    const report = { generatedAt: new Date().toISOString(), targets: summaries };
    report.total = combineTotals(summaries);

    if (opts.format === 'json') {
        const payload = JSON.stringify(report, null, 2);
        if (opts.output) {
            fs.writeFileSync(path.resolve(opts.output), payload + '\n');
        } else {
            console.log(payload);
        }
        return;
    }

    printTable(report);
    if (opts.output) {
        fs.writeFileSync(path.resolve(opts.output), JSON.stringify(report, null, 2) + '\n');
    }
}

function parseArgs(args) {
    const opts = { target: 'all', format: 'table', output: '', coverageBase: '' };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--target' || arg === '-t') {
            opts.target = args[++i] || '';
        } else if (arg === '--format' || arg === '-f') {
            opts.format = args[++i] || 'table';
        } else if (arg === '--output' || arg === '-o') {
            opts.output = args[++i] || '';
        } else if (arg === '--coverage-base') {
            opts.coverageBase = args[++i] || '';
        } else if (arg === '--help' || arg === '-h') {
            printHelp();
            process.exit(0);
        } else {
            throw new Error(`unknown argument ${arg}`);
        }
    }
    if (!['table', 'json'].includes(opts.format)) {
        throw new Error('--format must be either table or json');
    }
    return opts;
}

function printHelp() {
    console.log(`Usage: node src/coverage/full-source-summary.js [options]

Options:
  -t, --target <name>     Target name, comma-separated names, or all (default: all)
  -f, --format <format>   table or json (default: table)
  -o, --output <file>     Optional JSON output file; omitted means stdout only
  --coverage-base <dir>   Directory containing .nyc_output-<target>/coverage-final.json
  -h, --help              Show this help

Targets: ${Object.keys(TARGETS).join(', ')}`);
}

function resolveTarget(target, opts) {
    if (!opts.coverageBase) return target;
    return {
        ...target,
        coverageFile: path.join(path.resolve(opts.coverageBase), `.nyc_output-${target.name}/coverage-final.json`),
    };
}

function summarizeTarget(target) {
    const sourceFiles = enumerateSourceFiles(target);
    const coverage = readCoverage(target.coverageFile);
    const mappedCoverage = new Map();
    const unmappedCoverageKeys = [];

    for (const [coverageKey, fileCoverage] of Object.entries(coverage)) {
        const rel = normalizeCoverageKey(coverageKey, fileCoverage, target);
        if (rel) {
            mappedCoverage.set(rel, fileCoverage);
        } else {
            unmappedCoverageKeys.push(coverageKey);
        }
    }

    let sourceLines = 0;
    let coveredSourceLines = 0;
    let loadedSourceFiles = 0;
    let executableLines = 0;
    let coveredExecutableLines = 0;
    const missingFiles = [];
    const files = [];

    for (const file of sourceFiles) {
        const rel = file.rel;
        const loc = countSourceLines(file.abs);
        sourceLines += loc;

        const fileCoverage = mappedCoverage.get(rel);
        let covered = 0;
        let execTotal = 0;
        let execCovered = 0;
        if (fileCoverage) {
            loadedSourceFiles++;
            const summary = libCoverage.createFileCoverage(fileCoverage).toSummary();
            execTotal = summary.lines.total;
            execCovered = summary.lines.covered;
            covered = Math.min(loc, execCovered);
            executableLines += execTotal;
            coveredExecutableLines += execCovered;
        } else {
            missingFiles.push({ file: rel, sourceLines: loc });
        }

        coveredSourceLines += covered;
        files.push({ file: rel, sourceLines: loc, coveredSourceLines: covered, executableLines: execTotal, coveredExecutableLines: execCovered, loaded: !!fileCoverage });
    }

    missingFiles.sort((a, b) => b.sourceLines - a.sourceLines || a.file.localeCompare(b.file));

    return {
        name: target.name,
        coverageFile: target.coverageFile,
        sourceRoot: target.sourceRoot,
        sourceFiles: sourceFiles.length,
        loadedSourceFiles,
        missingSourceFiles: sourceFiles.length - loadedSourceFiles,
        sourceLines,
        coveredSourceLines,
        sourceLineCoveragePct: pct(coveredSourceLines, sourceLines),
        executableLines,
        coveredExecutableLines,
        executableLineCoveragePct: pct(coveredExecutableLines, executableLines),
        coverageEntries: Object.keys(coverage).length,
        mappedCoverageEntries: mappedCoverage.size,
        unmappedCoverageEntries: unmappedCoverageKeys.length,
        topMissingFiles: missingFiles.slice(0, 20),
        files,
    };
}

function enumerateSourceFiles(target) {
    const files = [];
    walk(target.sourceRoot, (abs) => {
        const rel = toPosix(path.relative(target.sourceRoot, abs));
        if (!target.extensions.includes(path.extname(abs))) return;
        if (target.include && !target.include.some((re) => re.test(rel))) return;
        if (target.exclude && target.exclude.some((re) => re.test(rel))) return;
        files.push({ abs, rel });
    });
    files.sort((a, b) => a.rel.localeCompare(b.rel));
    return files;
}

function walk(dir, onFile) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (['node_modules', 'dist', 'target', '.git'].includes(entry.name)) continue;
            walk(abs, onFile);
        } else if (entry.isFile()) {
            onFile(abs);
        }
    }
}

function readCoverage(file) {
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function normalizeCoverageKey(coverageKey, fileCoverage, target) {
    const candidates = [coverageKey, fileCoverage && fileCoverage.path].filter(Boolean);
    for (const candidate of candidates) {
        const normalized = normalizeOneCoveragePath(candidate, target);
        if (normalized) return normalized;
    }
    return '';
}

function normalizeOneCoveragePath(value, target) {
    let raw = String(value).split('?')[0].split('#')[0];
    try {
        const parsed = new URL(raw);
        raw = decodeURIComponent(parsed.pathname || '');
        raw = parsed.origin + raw;
    } catch (_) {}

    for (const prefix of target.urlPrefixes) {
        if (raw.startsWith(prefix)) {
            return cleanRel(raw.slice(prefix.length));
        }
    }

    try {
        const parsed = new URL(String(value));
        for (const prefix of target.urlPrefixes) {
            if (prefix.startsWith('/')) {
                const pathname = decodeURIComponent(parsed.pathname || '');
                if (pathname.startsWith(prefix)) return cleanRel(pathname.slice(prefix.length));
            }
        }
    } catch (_) {}

    if (path.isAbsolute(raw) && isInside(raw, target.sourceRoot)) {
        return cleanRel(path.relative(target.sourceRoot, raw));
    }

    return '';
}

function cleanRel(rel) {
    return toPosix(rel).replace(/^\/+/, '');
}

function isInside(child, parent) {
    const rel = path.relative(parent, child);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function countSourceLines(file) {
    const text = fs.readFileSync(file, 'utf8');
    let count = 0;
    let inBlock = false;
    for (const rawLine of text.split(/\r?\n/)) {
        let line = rawLine.trim();
        if (!line) continue;
        if (inBlock) {
            const end = line.indexOf('*/');
            if (end === -1) continue;
            line = line.slice(end + 2).trim();
            inBlock = false;
            if (!line) continue;
        }
        while (line.startsWith('/*')) {
            const end = line.indexOf('*/', 2);
            if (end === -1) {
                inBlock = true;
                line = '';
                break;
            }
            line = line.slice(end + 2).trim();
        }
        if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('<!--') || line.startsWith('-->')) continue;
        count++;
    }
    return count;
}

function combineTotals(summaries) {
    const total = summaries.reduce((acc, item) => {
        acc.sourceFiles += item.sourceFiles;
        acc.loadedSourceFiles += item.loadedSourceFiles;
        acc.missingSourceFiles += item.missingSourceFiles;
        acc.sourceLines += item.sourceLines;
        acc.coveredSourceLines += item.coveredSourceLines;
        acc.executableLines += item.executableLines;
        acc.coveredExecutableLines += item.coveredExecutableLines;
        acc.coverageEntries += item.coverageEntries;
        acc.mappedCoverageEntries += item.mappedCoverageEntries;
        acc.unmappedCoverageEntries += item.unmappedCoverageEntries;
        return acc;
    }, {
        sourceFiles: 0,
        loadedSourceFiles: 0,
        missingSourceFiles: 0,
        sourceLines: 0,
        coveredSourceLines: 0,
        executableLines: 0,
        coveredExecutableLines: 0,
        coverageEntries: 0,
        mappedCoverageEntries: 0,
        unmappedCoverageEntries: 0,
    });
    total.sourceLineCoveragePct = pct(total.coveredSourceLines, total.sourceLines);
    total.executableLineCoveragePct = pct(total.coveredExecutableLines, total.executableLines);
    return total;
}

function printTable(report) {
    const rows = report.targets.concat([{ name: 'TOTAL', ...report.total }]);
    const header = ['target', 'files', 'loaded', 'missing', 'source lines', 'covered', 'source %', 'exec covered/total', 'exec %'];
    const body = rows.map((row) => [
        row.name,
        String(row.sourceFiles),
        String(row.loadedSourceFiles),
        String(row.missingSourceFiles),
        String(row.sourceLines),
        String(row.coveredSourceLines),
        `${row.sourceLineCoveragePct.toFixed(2)}%`,
        `${row.coveredExecutableLines}/${row.executableLines}`,
        `${row.executableLineCoveragePct.toFixed(2)}%`,
    ]);
    printRows([header, ...body]);
    for (const target of report.targets) {
        if (target.topMissingFiles.length === 0) continue;
        console.log(`\n${target.name} largest unloaded source files:`);
        for (const item of target.topMissingFiles.slice(0, 10)) {
            console.log(`  ${item.sourceLines.toString().padStart(5)}  ${item.file}`);
        }
    }
}

function printRows(rows) {
    const widths = rows[0].map((_, idx) => Math.max(...rows.map((row) => row[idx].length)));
    for (const row of rows) {
        console.log(row.map((cell, idx) => cell.padEnd(widths[idx])).join('  '));
    }
}

function pct(covered, total) {
    return total > 0 ? (covered / total) * 100 : 100;
}

function toPosix(value) {
    return value.split(path.sep).join('/');
}

if (require.main === module) {
    try {
        main();
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }
}

module.exports = { TARGETS, summarizeTarget };
