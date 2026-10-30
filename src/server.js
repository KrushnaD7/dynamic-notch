// Local-only HTTP endpoint that hooks and scripts post events to.
//   POST /claude     Claude Code hook payload (sent by hooks/island-hook.js)
//   POST /activity   generic activity: { id, title, detail?, state, progress? }
//   GET  /state      current sessions (debugging)
const http = require('http');

const PORT = Number(process.env.ISLAND_PORT) || 47823;
const MAX_BODY = 512 * 1024;

function startServer(store) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(store.list(), null, 2));
      return;
    }
    if (req.method !== 'POST' || (req.url !== '/claude' && req.url !== '/activity')) {
      res.writeHead(404); res.end(); return;
    }
    // Browsers send an Origin header; hooks and scripts don't. Refuse web pages poking at us.
    if (req.headers.origin) { res.writeHead(403); res.end(); return; }

    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      body += c;
      if (body.length > MAX_BODY) { res.writeHead(413); res.end(); req.destroy(); }
    });
    req.on('end', () => {
      res.writeHead(204); res.end();
      let payload;
      try { payload = JSON.parse(body); } catch { return; }
      try {
        if (req.url === '/claude') store.handleClaude(payload);
        else store.handleActivity(payload);
      } catch (e) { console.error('[server] event failed:', e); }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startServer, PORT };
