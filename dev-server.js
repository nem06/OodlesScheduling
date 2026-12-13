'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const types = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8',
  'core.js': 'text/javascript; charset=utf-8', 'config.js': 'text/javascript; charset=utf-8', 'styles.css': 'text/css; charset=utf-8' };
const port = Number(process.env.UI_PORT || 5173);
const server = http.createServer(async (req, res) => {
  const name = req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0].slice(1);
  if (!Object.hasOwn(types, name)) { res.writeHead(404); res.end('Not found'); return; }
  try {
    const content = await fs.readFile(path.join(__dirname, name));
    res.writeHead(200, { 'Content-Type': types[name], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(content);
  } catch { res.writeHead(500); res.end('Could not load the UI'); }
});
server.listen(port, '127.0.0.1', () => console.log(`Oodles UI: http://127.0.0.1:${server.address().port}/`));
