// 実際の Claude Code を動かさずにオーバーレイを動かす。
//   node scripts/simulate.js check   状態遷移をアサートする（終了コードで判定）
//   node scripts/simulate.js demo    ゆっくり一周させて目で見る
// サーバ（npm run headless か electron .）が動いている前提。
const PORT = process.env.CC_OVERLAY_PORT || 7777;
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res;
}

const ev = (session, name, extra = {}) =>
  post('/e', {
    session_id: session,
    transcript_path: 'C:/tmp/t.jsonl',
    cwd: extra.cwd || 'C:/work/cc-overlay',
    hook_event_name: name,
    ...extra,
  });

// 実セッションが同じサーバに繋がっているので、自分の分だけを見る
const state = () => fetch(BASE + '/state?only=sim-').then((r) => r.json());

// ------------------------------------------------------------------ check
let pass = 0;
let fail = 0;

async function expect(label, want) {
  const s = await state();
  const got = s.state;
  if (got === want) {
    pass++;
    console.log(`  ok   ${label.padEnd(34)} ${got}`);
  } else {
    fail++;
    console.log(`  FAIL ${label.padEnd(34)} want=${want} got=${got}`);
  }
  return s;
}

async function check() {
  console.log('cc-overlay state machine check\n');
  await post('/reset?only=sim-', {});
  await sleep(60);
  await expect('セッション無し', 'asleep');

  console.log('\n[一発アニメが尺どおり next へ進む]');
  await ev('sim-S1', 'SessionStart');
  await sleep(80);
  await expect('SessionStart', 'wake');
  await sleep(200);
  await expect('  wake 再生中は保持', 'wake');
  await sleep(1100);
  await expect('  尺(1167ms)後に idle', 'idle');

  console.log('\n[ターンの進行]');
  await ev('sim-S1', 'UserPromptSubmit', { prompt: 'x' });
  await sleep(80);
  await expect('UserPromptSubmit', 'thinking');
  await ev('sim-S1', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm run build 2>&1 | tail -40' } });
  await sleep(80);
  const w = await expect('PreToolUse', 'working');
  console.log(`       tool = ${w.lead.tool.name} · ${w.lead.tool.brief}`);
  if (w.lead.tool.name !== 'Bash' || !w.lead.tool.brief.startsWith('npm run build')) {
    fail++; console.log('  FAIL tool_input からのブリーフ抽出');
  } else pass++;
  await ev('sim-S1', 'PostToolUse', { tool_name: 'Bash' });
  await sleep(80);
  await expect('PostToolUse', 'thinking');

  console.log('\n[承認待ち]');
  await ev('sim-S1', 'PermissionRequest', { tool_name: 'Write', tool_input: { file_path: 'C:/a/settings.json' } });
  await sleep(80);
  const ap = await expect('PermissionRequest', 'approval');
  if (ap.attention !== true) { fail++; console.log('  FAIL attention フラグ'); } else pass++;
  await ev('sim-S1', 'PermissionDenied', { tool_name: 'Write' });
  await sleep(80);
  await expect('PermissionDenied で解ける', 'thinking');
  await ev('sim-S1', 'Notification', { message: 'Claude needs your permission to use Bash' });
  await sleep(80);
  await expect('Notification(permission)', 'approval');
  await ev('sim-S1', 'Notification', { message: 'なんでもない通知' });
  await sleep(80);
  await expect('  関係ない通知では変わらない', 'approval');
  await ev('sim-S1', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  await sleep(80);
  await expect('  許可されてツールが走る', 'working');

  console.log('\n[エラーと完了]');
  await ev('sim-S1', 'PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  await sleep(80);
  await expect('PostToolUseFailure', 'error');
  await ev('sim-S1', 'Stop');
  await sleep(80);
  await expect('Stop', 'done');
  await sleep(760);
  await expect('  尺(750ms)後に idle', 'idle');

  console.log('\n[一発アニメの割り込み]');
  await ev('sim-S1', 'Stop');
  await sleep(60);
  await expect('Stop', 'done');
  await ev('sim-S1', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
  await sleep(80);
  await expect('  done を中断して approval', 'approval');
  await sleep(800);
  await expect('  中断後に idle へ戻らない', 'approval');

  console.log('\n[優先度と複数セッション]');
  await post('/reset?only=sim-', {});
  await sleep(60);
  await ev('sim-A', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'pytest -q' }, cwd: 'C:/work/other-project' });
  await ev('sim-B', 'UserPromptSubmit', { prompt: 'y' });
  await sleep(100);
  let s = await expect('working > thinking', 'working');
  if (s.sessionCount !== 2) { fail++; console.log('  FAIL セッション数'); } else pass++;
  await ev('sim-B', 'PermissionRequest', { tool_name: 'Edit', tool_input: { file_path: 'C:/p/machine.js' } });
  await sleep(80);
  s = await expect('approval > working', 'approval');
  if (s.lead.id !== 'sim-B') { fail++; console.log('  FAIL lead が B でない'); } else pass++;
  await ev('sim-A', 'PostToolUseFailure', { tool_name: 'Bash' });
  await sleep(80);
  await expect('approval > error', 'approval');

  console.log('\n[表示セッションの固定]');
  // A=考え中(55) / B=作業中(60) にして、優先度の低い A を固定する
  await post('/reset?only=sim-', {});
  await sleep(60);
  await ev('sim-A', 'UserPromptSubmit', { prompt: 'a', cwd: 'C:/work/other-project' });
  await ev('sim-B', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'pytest -q' } });
  await sleep(100);
  s = await state();
  if (s.lead.id !== 'sim-B') { fail++; console.log('  FAIL 前提が崩れている: lead=' + s.lead.id); } else pass++;

  const setPin = (id) => fetch(BASE + '/pin', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: id }),
  });

  await setPin('sim-A');
  await sleep(80);
  s = await state();
  if (s.lead.id === 'sim-A' && s.pinned === 'sim-A' && s.pinOverridden === false) {
    pass++; console.log('  ok   固定すると優先度を無視して先頭に来る (A:考え中 < B:作業中)');
  } else { fail++; console.log('  FAIL 固定: lead=' + (s.lead && s.lead.id) + ' pinned=' + s.pinned); }

  // 承認待ちは固定より優先する（見逃さないことが目的なので）
  await ev('sim-B', 'PermissionRequest', { tool_name: 'Write', tool_input: { file_path: 'x.js' } });
  await sleep(80);
  s = await state();
  if (s.lead.id === 'sim-B' && s.pinOverridden === true && s.pinned === 'sim-A') {
    pass++; console.log('  ok   承認待ちは固定に割り込む（固定自体は保持）');
  } else { fail++; console.log('  FAIL 割り込み: lead=' + s.lead.id + ' overridden=' + s.pinOverridden); }

  await ev('sim-B', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  await sleep(80);
  s = await state();
  if (s.lead.id === 'sim-A' && s.pinOverridden === false) {
    pass++; console.log('  ok   承認が解けたら固定に戻る');
  } else { fail++; console.log('  FAIL 復帰: lead=' + s.lead.id); }

  await setPin(null);
  await sleep(80);
  s = await state();
  if (!s.pinned && s.lead.id === 'sim-B') { pass++; console.log('  ok   固定を解除すると優先度順に戻る'); }
  else { fail++; console.log('  FAIL 解除: pinned=' + s.pinned + ' lead=' + s.lead.id); }

  console.log('\n[効果音の合図]');
  {
    // SSE を張って cue が飛んでくるか見る
    const seen = [];
    const ac = new AbortController();
    const res = await fetch(BASE + '/events', { signal: ac.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const pump = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (const chunk of buf.split('\n\n')) {
          const m = /^event: cue\ndata: (.+)$/m.exec(chunk);
          if (m) { try { seen.push(JSON.parse(m[1]).kind); } catch {} }
        }
        buf = buf.slice(-2000);
      }
    })().catch(() => {});

    await sleep(120);
    await ev('sim-C', 'SessionStart');                       // wake
    await sleep(80);
    await ev('sim-C', 'PermissionRequest', { tool_name: 'Write' });   // approval
    await sleep(80);
    await ev('sim-C', 'PostToolUseFailure', { tool_name: 'Bash' });   // error
    await sleep(80);
    await ev('sim-C', 'Stop');                               // done
    await sleep(250);
    ac.abort();
    await pump;

    for (const k of ['wake', 'approval', 'error', 'done']) {
      if (seen.includes(k)) { pass++; console.log('  ok   cue: ' + k); }
      else { fail++; console.log('  FAIL cue が来ない: ' + k + '  (来たもの: ' + seen.join(',') + ')'); }
    }
  }
  await post('/reset?only=sim-', {});
  await sleep(60);

  console.log('\n[statusLine の数値]');
  await post('/s', {
    session_id: 'sim-B', model: { display_name: 'Opus 5' },
    context_window: { used_percentage: 83.4 }, cost: { total_cost_usd: 1.27 },
    rate_limits: { five_hour: { used_percentage: 41, resets_at: '2026-08-27T18:00:00Z' } },
  });
  await sleep(100);
  s = await state();
  const okNum = s.lead.contextPct === 83.4 && s.lead.model === 'Opus 5' && s.lead.costUsd === 1.27;
  if (okNum) { pass++; console.log(`  ok   ctx=${s.lead.contextPct}% model=${s.lead.model} cost=$${s.lead.costUsd} 5h=${s.lead.fiveHourPct}%`); }
  else { fail++; console.log('  FAIL statusLine の取り込み: ' + JSON.stringify(s.lead)); }

  console.log('\n[ツール履歴と依頼内容]');
  await post('/reset?only=sim-', {});
  await sleep(60);
  await ev('sim-T1', 'UserPromptSubmit', { prompt: '  要素が\n少ないので   追加して  ' });
  await sleep(80);
  s = await state();
  if (s.lead.prompt === '要素が 少ないので 追加して') {
    pass++; console.log(`  ok   依頼を1行に畳んで保持 「${s.lead.prompt}」`);
  } else { fail++; console.log('  FAIL 依頼の取り込み: ' + JSON.stringify(s.lead.prompt)); }

  await ev('sim-T1', 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.js' } });
  await ev('sim-T1', 'PostToolUse', { tool_name: 'Read' });
  await ev('sim-T1', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  await ev('sim-T1', 'PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  await ev('sim-T1', 'PreToolUse', { tool_name: 'mcp__Claude_Browser__computer', tool_input: { action: 'screenshot' } });
  await sleep(120);
  s = await state();
  const got = s.lead.trail.map((t) => t.name + ':' + t.status).join(' → ');
  const want = 'Read:ok → Bash:fail → Claude_Browser/computer:run';
  if (got === want) { pass++; console.log('  ok   履歴 ' + got); }
  else { fail++; console.log(`  FAIL 履歴\n       want=${want}\n       got =${got}`); }
  if (s.lead.failCount === 1) { pass++; console.log('  ok   失敗の数 1'); }
  else { fail++; console.log('  FAIL failCount=' + s.lead.failCount); }

  await ev('sim-T1', 'UserPromptSubmit', { prompt: '次のお願い' });
  await sleep(80);
  s = await state();
  if (s.lead.trail.length === 0 && s.lead.prompt === '次のお願い') {
    pass++; console.log('  ok   ターンが変わると履歴がリセットされる');
  } else { fail++; console.log('  FAIL ターン跨ぎのリセット: ' + JSON.stringify(s.lead.trail)); }

  console.log('\n[statusLine の追加フィールド]');
  await post('/s', {
    session_id: 'sim-T1', session_name: 'バーの要素追加',
    model: { display_name: 'Opus 5' }, version: '2.1.246',
    context_window: { used_percentage: 63.4, total_input_tokens: 126800, context_window_size: 200000 },
    cost: { total_cost_usd: 1.27, total_lines_added: 412, total_lines_removed: 96 },
    rate_limits: { five_hour: { used_percentage: 41, resets_at: Math.floor(Date.now() / 1000) + 7500 } },
    effort: { level: 'high' }, fast_mode: true,
    workspace: { current_dir: 'C:/work/cc-overlay', repo: { owner: 'you', name: 'cc-overlay' } },
    worktree: { branch: 'main' },
    pr: { number: 42, review_state: 'changes_requested' },
  });
  await sleep(100);
  s = await state();
  const L = s.lead;
  const checks = [
    ['session_name', L.sessionName === 'バーの要素追加'],
    ['repo/branch', L.repo === 'you/cc-overlay' && L.branch === 'main'],
    ['PR', L.pr && L.pr.number === 42 && L.pr.state === 'changes_requested'],
    ['差分行数', L.linesAdded === 412 && L.linesRemoved === 96],
    ['トークン数', L.inputTokens === 126800 && L.contextSize === 200000],
    ['5時間枠', L.fiveHourPct === 41 && L.fiveHourResetsAt > 0],
    ['effort/fast', L.effort === 'high' && L.fastMode === true],
  ];
  for (const [name, ok] of checks) {
    if (ok) { pass++; console.log('  ok   ' + name); }
    else { fail++; console.log('  FAIL ' + name); }
  }

  console.log('\n[途中からの起動: statusLine だけでセッションを拾えるか]');
  await post('/reset?only=sim-', {});
  await sleep(60);
  await post('/s', {
    session_id: 'sim-MID', model: { display_name: 'Opus 5' },
    workspace: { current_dir: 'C:/work/other-project' },
    context_window: { used_percentage: 37.2 },
  });
  await sleep(100);
  s = await expect('statusLine のみで idle', 'idle');
  if (s.lead && s.lead.contextPct === 37.2 && s.lead.dir === 'other-project') {
    pass++; console.log(`  ok   ctx と cwd も拾えている (${s.lead.dir} ${s.lead.contextPct}%)`);
  } else { fail++; console.log('  FAIL statusLine からの cwd/ctx: ' + JSON.stringify(s.lead)); }
  await ev('sim-MID', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  await sleep(80);
  await expect('  次のフックが上書きする', 'working');

  console.log('\n[セッション終了]');
  await post('/reset?only=sim-', {});
  await sleep(60);
  await ev('sim-S1', 'SessionStart');
  await sleep(1300);
  await ev('sim-S1', 'SessionEnd');
  await sleep(80);
  await expect('SessionEnd', 'sleep');
  await sleep(1300);
  await expect('  尺(1250ms)後に asleep', 'asleep');
  s = await state();
  if (s.sessionCount !== 0) { fail++; console.log('  FAIL セッションが残っている'); } else pass++;

  await post('/reset?only=sim-', {});
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

// ------------------------------------------------------------------- demo
async function demo() {
  console.log('demo: バーを見ながらどうぞ。Ctrl+C で止まります。');
  await post('/reset?only=sim-', {});
  const S = 'sim-demo';
  const steps = [
    [600, 'SessionStart', {}],
    [1600, 'UserPromptSubmit', { prompt: 'ビルドを直して' }],
    [1400, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'C:/p/src/server.js' } }],
    [1100, 'PostToolUse', { tool_name: 'Read' }],
    [900, 'PreToolUse', { tool_name: 'Grep', tool_input: { pattern: 'createServer' } }],
    [1200, 'PostToolUse', { tool_name: 'Grep' }],
    [900, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm run build 2>&1 | tail -40' } }],
    [3200, 'PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm run build' } }],
    [2600, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'C:/p/src/machine.js' } }],
    [1600, 'PostToolUse', { tool_name: 'Edit' }],
    [800, 'PermissionRequest', { tool_name: 'Write', tool_input: { file_path: 'C:/Users/you/.claude/settings.json' } }],
    [4500, 'PreToolUse', { tool_name: 'Write', tool_input: { file_path: 'settings.json' } }],
    [1400, 'PostToolUse', { tool_name: 'Write' }],
    [900, 'Stop', {}],
    [3000, 'SessionEnd', {}],
  ];
  let pct = 18;
  for (const [wait, name, extra] of steps) {
    await sleep(wait);
    await ev(S, name, extra);
    pct = Math.min(97, pct + 6);
    await post('/s', {
      session_id: S, model: { display_name: 'Opus 5' },
      context_window: { used_percentage: pct },
      cost: { total_cost_usd: +(pct * 0.02).toFixed(2) },
    });
    console.log(`  ${name}`);
  }
  await sleep(1500);
  console.log('demo end');
}

const mode = process.argv[2] || 'check';
fetch(BASE + '/health')
  .then(() => (mode === 'demo' ? demo() : check()))
  .catch(() => {
    console.error(`サーバに繋がりません (${BASE})。先に "npm run headless" か "npm start" を実行してください。`);
    process.exit(2);
  });
