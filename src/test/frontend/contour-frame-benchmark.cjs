// Browser frame benchmark for one contour_animation.js update: generatePerlin() + draw() + the browser's
// own style/layout/paint. No npm: this starts a small local server, you open the URL it prints in your
// browser, and the results come back here as JSON lines. Close DevTools while it runs.
//   node src/test/frontend/contour-frame-benchmark.cjs
//   node src/test/frontend/contour-frame-benchmark.cjs --w=1280 --h=200 --res=10 --levels=10
// Options: --w --h --res --levels --scale --dampening --height --curve --tension --updates
//          --variant=current|reuse (reuse = keep the <path>s and only set d)  --port (default 8123)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../main/resources/static');
const page = path.join(__dirname, 'contour-frame-benchmark.html');

const arg = (name, fallback) => {
    const found = process.argv.find((a) => a.startsWith(`--${name}=`));
    return found ? found.slice(name.length + 3) : fallback;
};
const num = (name, fallback) => +arg(name, fallback);
// The same contour arguments as render-benchmark.cjs
const base = { res: num('res', 10), levels: num('levels', 10), scale: num('scale', 0.21), dampening: num('dampening', 0.35),
    height: num('height', 1.5), curve: arg('curve', 'catmullRom'), tension: num('tension', 1),
    variant: arg('variant', 'current'), updates: num('updates', 40), warmup: 5 };
// No size given: a keys strip and a full view, at the given res and at half of it
const configs = process.argv.some((a) => a.startsWith('--w=') || a.startsWith('--h='))
    ? [{ ...base, w: num('w', 1280), h: num('h', 200) }]
    : [[1280, 200], [1280, 720]].flatMap(([w, h]) => [base.res, base.res / 2].map((res) => ({ ...base, w, h, res })));

const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
let received = 0;
const server = http.createServer((req, res) => {
    // Cross-origin isolation: without it Firefox rounds performance.now() to 1 ms; with it, to about 20 µs
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/result') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
            console.log(body);
            res.end('ok');
            if (++received === configs.length + 1) {   // one line per config, then the browser line
                console.log(JSON.stringify({ done: configs.length + ' configs' }));
                // No process.exit(): on Windows it can quit before the last lines reach the terminal or
                // Tee-Object. Closing the server (and the browser's keep-alive connection) lets Node end by itself.
                server.close();
                server.closeAllConnections?.();
            }
        });
        return;
    }
    if (url.pathname === '/configs') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(configs));
        return;
    }
    // "/" is the benchmark page; "/static/..." is served from src/main/resources/static
    const file = url.pathname === '/' ? page
        : url.pathname.startsWith('/static/') ? path.join(root, decodeURIComponent(url.pathname.slice(8))) : null;
    if (!file || !file.startsWith(file === page ? page : root + path.sep) || !fs.existsSync(file)) {
        res.statusCode = 404;
        res.end('not found');
        return;
    }
    res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');   // always the files on disk now
    fs.createReadStream(file).pipe(res);
});
server.listen(num('port', 8123), '127.0.0.1', () => {
    console.log(JSON.stringify({ open: `http://localhost:${server.address().port}/`, configs: configs.length,
        note: 'open this URL in your browser, close DevTools, keep the tab in front' }));
});
