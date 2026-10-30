// Local-only HTTP endpoint that hooks and scripts post events to.
//   POST /claude       Claude Code hook payload (hooks/island-hook.js)
//   POST /permission   PermissionRequest hook; the response is held until you answer on the island
//   POST /status       status-line data: per-account usage (hooks/island-statusline.js)
//   POST /activity     generic activity: { id, title, detail?, state, progress? } (scripts/island.js)
//   POST /shelf        { paths: [...] } add files to the shelf (Explorer "Send to")
//   GET  /state        current sessions (debugging)
const http = require('http');

const PORT = Number(process.env.ISLAND_PORT) || 47823;
const MAX_BODY = 512 * 1024;

function startServer(handlers) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(handlers.state(), null, 2));
      return;
    }
    const route = req.method === 'POST' && {
      '/claude': handlers.claude, '/permission': handlers.permission, '/status': handlers.status,
      '/activity': handlers.activity, '/shelf': handlers.shelf,
    }[req.url];
    if (!route) { res.writeHead(404); res.end(); return; }
    // Browsers send an Origin header; hooks and scripts don't. Refuse web pages poking at us.
    if (req.headers.origin) { res.writeHead(403); res.end(); return; }

    let body = '';
    let tooBig = false;
    req.setEncoding('utf8');
    req.on('data', (c) => {
      body += c;
      if (body.length > MAX_BODY) { tooBig = true; res.writeHead(413); res.end(); req.destroy(); }
    });
    req.on('end', () => {
      if (tooBig) return;
      let payload;
      try { payload = JSON.parse(body); } catch { res.writeHead(400); res.end(); return; }
      // /permission answers later; everything else is fire-and-forget.
      if (req.url !== '/permission') { res.writeHead(204); res.end(); }
      try { route(payload, res); } catch (e) {
        console.error('[server] event failed:', e);
        if (!res.headersSent) { res.writeHead(500); res.end(); }
      }
    });
  });
  server.requestTimeout = 0;   // permission requests stay open for a long time
  server.headersTimeout = 10000;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startServer, PORT };
