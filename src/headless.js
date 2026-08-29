// Electron 抜きでサーバ + 状態機械だけ起動する。
// フックが 127.0.0.1 に届いているかの確認用。
// UI は http://127.0.0.1:7777/ui/ をブラウザで開けば見える。
const cfg = require('./config').read();
const { Machine } = require('./machine');
const { createServer, listen } = require('./server');

const machine = new Machine({ staleSessionMs: cfg.staleSessionMs });
const server = createServer(machine);

const t = (d) => new Date(d).toTimeString().slice(0, 8);

machine.on('change', (s) => {
  const lead = s.lead;
  const tool = lead && lead.tool ? ` ${lead.tool.name}${lead.tool.brief ? ' · ' + lead.tool.brief : ''}` : '';
  const ctx = lead && lead.contextPct != null ? ` ctx=${lead.contextPct.toFixed(0)}%` : '';
  console.log(
    `${t(s.at)}  ${String(s.state).padEnd(9)} ${s.label.padEnd(5)}` +
    ` sessions=${s.sessionCount}${tool}${ctx}`
  );
});

listen(server, cfg.port)
  .then(() => {
    console.log(`[overlay] listening on http://127.0.0.1:${cfg.port}`);
    console.log(`[overlay]   hooks      POST /e`);
    console.log(`[overlay]   statusLine POST /s`);
    console.log(`[overlay]   ui         http://127.0.0.1:${cfg.port}/ui/`);
    console.log(`[overlay]   debug      http://127.0.0.1:${cfg.port}/debug`);
  })
  .catch((e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`[overlay] port ${cfg.port} is already in use (overlay already running?)`);
    } else {
      console.error('[overlay]', e.message);
    }
    process.exit(1);
  });

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(); machine.dispose(); process.exit(0); });
}
