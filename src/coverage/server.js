/**
 * Tiny HTTP sink that receives coverage payloads from the instrumented pages
 * and hands them to the CoverageCollector.
 *
 * Exposes a single endpoint (POST, any path) that accepts a JSON body
 * which is the raw contents of window.__coverage__.
 */

const http = require('http');

const ENDPOINT_PATH = '/__coverage__';

/**
 * @param {import('./collector')} collector
 * @param {{host?: string, port?: number, maxBytes?: number}} [opts]
 * @returns {Promise<{server: http.Server, url: string, port: number}>}
 */
function startCoverageServer(collector, opts = {}) {
    const host = opts.host || '127.0.0.1';
    const port = opts.port || 9753;
    const maxBytes = opts.maxBytes || 64 * 1024 * 1024; // 64 MB cap per payload

    const server = http.createServer((req, res) => {
        // CORS pre-flight for fetch() calls from the browser.
        if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders());
            return res.end();
        }

        if (req.method !== 'POST' || !req.url.startsWith(ENDPOINT_PATH)) {
            res.writeHead(404, corsHeaders({ 'Content-Type': 'text/plain' }));
            return res.end('not found');
        }

        const chunks = [];
        let size = 0;
        let overflow = false;

        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
                overflow = true;
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', () => {
            if (overflow) {
                res.writeHead(413, corsHeaders({ 'Content-Type': 'text/plain' }));
                return res.end('payload too large');
            }
            const body = Buffer.concat(chunks).toString('utf8');
            if (!body) {
                res.writeHead(204, corsHeaders());
                return res.end();
            }
            try {
                const cov = JSON.parse(body);
                collector.add(cov);
                res.writeHead(204, corsHeaders());
                res.end();
            } catch (err) {
                res.writeHead(400, corsHeaders({ 'Content-Type': 'text/plain' }));
                res.end('bad json: ' + err.message);
            }
        });

        req.on('error', () => { /* ignore */ });
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
            const addr = server.address();
            resolve({
                server,
                port: addr.port,
                url: `http://${host}:${addr.port}${ENDPOINT_PATH}`,
            });
        });
    });
}

function corsHeaders(extra = {}) {
    return Object.assign({
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
    }, extra);
}

module.exports = { startCoverageServer, ENDPOINT_PATH };
