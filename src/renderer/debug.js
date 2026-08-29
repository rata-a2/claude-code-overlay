// デバッグ用。実際の Claude Code を動かさずに 9 状態を全部通せるようにする。
(() => {
  'use strict';
  const sid = () => document.getElementById('sid').value || 'dbg-0001';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const post = (path, body) =>
    fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {});

  const ev = (name, extra = {}, session = null) =>
    post('/e', {
      session_id: session || sid(),
      transcript_path: 'C:/tmp/x.jsonl',
      cwd: 'C:/work/cc-overlay',
      hook_event_name: name,
      ...extra,
    });

  // --- 単発ボタン ---------------------------------------------------------
  const QUICK = [
    ['SessionStart', {}],
    ['UserPromptSubmit', { prompt: 'テストして' }],
    ['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test -- --run' } }],
    ['PostToolUse', { tool_name: 'Bash' }],
    ['PermissionRequest', { tool_name: 'Write', tool_input: { file_path: 'C:/x/src/main.js' } }],
    ['PermissionDenied', { tool_name: 'Write' }],
    ['Notification', { message: 'Claude needs your permission to use Bash' }],
    ['PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm run build' } }],
    ['Stop', {}],
    ['StopFailure', {}],
    ['SessionEnd', {}],
  ];
  const quick = document.getElementById('quick');
  for (const [name, extra] of QUICK) {
    const b = document.createElement('button');
    b.textContent = name;
    b.onclick = () => ev(name, extra);
    quick.appendChild(b);
  }

  // --- シナリオ -----------------------------------------------------------
  const SCN = {
    async turn() {
      await ev('SessionStart', { source: 'startup' });
      await sleep(1400);
      await ev('UserPromptSubmit', { prompt: 'ビルドを直して' });
      await sleep(1200);
      await ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'C:/p/src/server.js' } });
      await sleep(900);
      await ev('PostToolUse', { tool_name: 'Read' });
      await sleep(700);
      await ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm run build 2>&1 | tail -40' } });
      await sleep(2600);
      await ev('PostToolUse', { tool_name: 'Bash' });
      await sleep(800);
      await ev('Stop', {});
    },
    async approval() {
      await ev('UserPromptSubmit', { prompt: '設定を書き換えて' });
      await sleep(900);
      await ev('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'settings.json' } });
      await sleep(800);
      await ev('PostToolUse', { tool_name: 'Read' });
      await sleep(600);
      await ev('PermissionRequest', {
        tool_name: 'Write',
        tool_input: { file_path: 'C:/Users/you/.claude/settings.json' },
      });
    },
    async error() {
      await ev('UserPromptSubmit', { prompt: 'テスト回して' });
      await sleep(700);
      await ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
      await sleep(1800);
      await ev('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    },
    async two() {
      await ev('SessionStart', {}, 'dbg-A');
      await ev('SessionStart', {}, 'dbg-B');
      await sleep(1400);
      await post('/e', {
        session_id: 'dbg-A', hook_event_name: 'PreToolUse',
        cwd: 'C:/work/other-project',
        tool_name: 'Bash', tool_input: { command: 'pytest -q' },
      });
      await sleep(900);
      await post('/e', {
        session_id: 'dbg-B', hook_event_name: 'PermissionRequest',
        cwd: 'C:/work/cc-overlay',
        tool_name: 'Edit', tool_input: { file_path: 'C:/p/src/machine.js' },
      });
    },
    async end() {
      await ev('SessionEnd', { reason: 'exit' });
    },
    async status() {
      let pct = 12;
      for (let i = 0; i < 9; i++) {
        await post('/s', {
          session_id: sid(),
          model: { display_name: 'Opus 5' },
          context_window: { used_percentage: pct },
          cost: { total_cost_usd: 0.42 + i * 0.11 },
          rate_limits: { five_hour: { used_percentage: 30 + i * 5 } },
        });
        pct += 11;
        await sleep(700);
      }
    },
  };
  for (const b of document.querySelectorAll('[data-scn]')) {
    b.onclick = () => SCN[b.dataset.scn]();
  }

  document.getElementById('reset').onclick = () =>
    fetch('/reset', { method: 'POST' }).catch(() => {});

  // --- 表示 ---------------------------------------------------------------
  const snapEl = document.getElementById('snap');
  const logEl = document.getElementById('log');

  const es = new EventSource('/events');
  es.addEventListener('state', (e) => {
    const s = JSON.parse(e.data);
    snapEl.textContent = JSON.stringify(
      { state: s.state, label: s.label, accent: s.accent, count: s.sessionCount, lead: s.lead },
      null, 1
    );
    refreshLog();
  });

  let busy = false;
  async function refreshLog() {
    if (busy) return;
    busy = true;
    try {
      const rows = await fetch('/log').then((r) => r.json());
      logEl.innerHTML = '';
      for (const r of rows.slice(0, 24)) {
        const tr = document.createElement('tr');
        const t = new Date(r.at).toTimeString().slice(0, 8);
        for (const [v, cls] of [[t, ''], [r.session, ''], [r.event, ''], [r.tool, ''], [r.note, 'note']]) {
          const td = document.createElement('td');
          td.className = cls;
          td.textContent = v || '';
          tr.appendChild(td);
        }
        logEl.appendChild(tr);
      }
    } catch {}
    busy = false;
  }
  refreshLog();
  setInterval(refreshLog, 2000);
})();
