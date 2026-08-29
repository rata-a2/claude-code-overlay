// 127.0.0.1 だけに開くローカルサーバ。
//   POST /e   Claude Code の http フック（同期。即 200 を返して後で処理する）
//   POST /s   statusLine ラッパからの数値
//   GET  /state   現在のスナップショット(JSON)
//   GET  /events  SSE。レンダラとデバッグページが購読する
//   GET  /ui/*    レンダラ本体（Electron からも普通のブラウザからも同じものを見る）
//   GET  /assets/* マスコット
const http = require('http');
const fs = require('fs');
const path = require('path');

const config = require('./config');

const ROOT = path.join(__dirname, '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

// ../ で外に出られないように解決する
function safeJoin(base, urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  const p = path.resolve(base, rel);
  return p.startsWith(path.resolve(base)) ? p : null;
}

function serveStatic(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function createServer(machine, opts = {}) {
  const clients = new Set();
  const onChange = (snap) => broadcast('state', snap);
  const onCue = (cue) => broadcast('cue', cue);

  function broadcast(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try { res.write(frame); } catch { clients.delete(res); }
    }
  }

  machine.on('change', onChange);
  machine.on('cue', onCue);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;

    // --- フック受け口 ---------------------------------------------------
    // http フックは同期なので、まず 200 を返してから処理する。
    // body を返すと PermissionRequest では「判断」と解釈されうるので必ず空にする。
    if (req.method === 'POST' && (p === '/e' || p === '/s')) {
      const body = await readBody(req);
      res.writeHead(200, { 'Content-Length': '0' });
      res.end();
      setImmediate(() => {
        let json;
        try { json = JSON.parse(body); } catch { return; }
        try {
          if (p === '/e') machine.handleEvent(json);
          else machine.handleStatus(json);
        } catch (e) {
          console.error('[overlay] handler error:', e && e.message);
        }
      });
      return;
    }

    // デバッグページ用。セッションを捨てて asleep に戻す。
    // ?only=<接頭辞> を付けると、その接頭辞のセッションだけ消す
    // （実セッションが繋がっている最中にテストを回しても巻き込まない）
    if (req.method === 'POST' && p === '/reset') {
      const only = url.searchParams.get('only');
      for (const id of [...machine.sessions.keys()]) {
        if (only && !String(id).startsWith(only)) continue;
        machine._clearTimer(id);
        machine.sessions.delete(id);
        machine.status.delete(id);
      }
      if (!only) machine.log.length = 0;
      machine._emit();
      res.writeHead(200, { 'Content-Length': '0' });
      res.end();
      return;
    }

    // 表示するセッションを固定する。{"session_id": null} で自動に戻す
    if (req.method === 'POST' && p === '/pin') {
      const body = await readBody(req);
      let id = null;
      try { id = (JSON.parse(body || '{}').session_id) || null; } catch {}
      const now = machine.setPin(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ pinned: now }));
      return;
    }

    // 効果音を試聴するため、合図を手で投げられるようにしておく
    if (req.method === 'POST' && p === '/cue') {
      const body = await readBody(req);
      let kind = null;
      try { kind = JSON.parse(body || '{}').kind || null; } catch {}
      if (kind) broadcast('cue', { kind, session: 'manual', at: Date.now() });
      res.writeHead(200, { 'Content-Length': '0' });
      res.end();
      return;
    }

    // レンダラの自己申告。「音が鳴らない」の切り分け用に AudioContext の状態を持つ
    if (req.method === 'POST' && p === '/diag') {
      const body = await readBody(req);
      try { server.diag = { ...JSON.parse(body), at: Date.now() }; } catch {}
      res.writeHead(200, { 'Content-Length': '0' });
      res.end();
      return;
    }

    if (p === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true, pid: process.pid, uptime: process.uptime(),
        clients: clients.size,              // レンダラが繋がっているか
        electron: !!process.versions.electron,
        sessions: machine.sessions.size,
        renderer: server.diag || null,      // audio: 'running' なら効果音は出せる状態
        window: server.windowInfo ? server.windowInfo() : null,
      }));
      return;
    }

    // 見た目の設定。レンダラが起動時に読み、変更時は SSE の 'config' で受け直す
    if (p === '/config') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(config.display()));
      return;
    }

    if (p === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(machine.snapshot(url.searchParams.get('only') || undefined)));
      return;
    }

    if (p === '/log') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(machine.log));
      return;
    }

    if (p === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 1000\n\n');
      res.write(`event: state\ndata: ${JSON.stringify(machine.snapshot())}\n\n`);
      clients.add(res);
      const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch {} }, 20000);
      req.on('close', () => { clearInterval(ka); clients.delete(res); });
      return;
    }

    // --- 静的 -----------------------------------------------------------
    if (req.method === 'GET') {
      if (p === '/' || p === '/ui' || p === '/ui/') {
        serveStatic(res, path.join(ROOT, 'src', 'renderer', 'index.html'));
        return;
      }
      if (p.startsWith('/ui/')) {
        const f = safeJoin(path.join(ROOT, 'src', 'renderer'), p.slice(4));
        if (f) { serveStatic(res, f); return; }
      }
      if (p === '/favicon.ico') {
        serveStatic(res, path.join(ROOT, 'assets', 'tray.png'));
        return;
      }
      if (p.startsWith('/assets/')) {
        const f = safeJoin(path.join(ROOT, 'assets'), p.slice(8));
        if (f) { serveStatic(res, f); return; }
      }
      // /ui/ 配下に寄せる。ここで直接返すと ./debug.js が /debug.js に化ける
      if (p === '/debug') {
        res.writeHead(302, { Location: '/ui/debug.html' }).end();
        return;
      }
      if (p === '/states') {
        res.writeHead(302, { Location: '/ui/states.html' }).end();
        return;
      }
      if (p === '/sound') {
        res.writeHead(302, { Location: '/ui/audition.html' }).end();
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  });

  server.on('close', () => {
    machine.off('change', onChange);
    machine.off('cue', onCue);
  });
  server.broadcast = broadcast;
  server.clientCount = () => clients.size;
  return server;
}

function listen(server, port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

module.exports = { createServer, listen };
