// statusLine のラッパ。
// 1) 受け取った JSON をそのままオーバーレイへ投げる
// 2) ターミナル用に1行だけ echo する
// オーバーレイが落ちていてもステータス行は必ず出す。ここで失敗してはいけない。
const PORT = process.env.CC_OVERLAY_PORT || 7777;
const POST_TIMEOUT_MS = 300;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', main);
// stdin が来ないまま吊られないように保険
setTimeout(() => { if (!raw) main(); }, 1500).unref();

let done = false;
async function main() {
  if (done) return;
  done = true;

  let d = {};
  try { d = JSON.parse(raw); } catch {}

  const send = fetch(`http://127.0.0.1:${PORT}/s`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw || '{}',
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  }).catch(() => {});

  process.stdout.write(line(d) + '\n');
  await send;
  process.exit(0);
}

function line(d) {
  const parts = [];
  const model = d.model && (d.model.display_name || d.model.id);
  if (model) parts.push(model);

  const dir = (d.workspace && (d.workspace.current_dir || d.workspace.project_dir)) || d.cwd;
  if (dir) parts.push(String(dir).split(/[\\/]/).filter(Boolean).pop());

  const pct = d.context_window && d.context_window.used_percentage;
  if (typeof pct === 'number') parts.push(`ctx ${Math.round(pct)}%`);

  const five = d.rate_limits && d.rate_limits.five_hour && d.rate_limits.five_hour.used_percentage;
  if (typeof five === 'number') parts.push(`5h ${Math.round(five)}%`);

  const cost = d.cost && d.cost.total_cost_usd;
  if (typeof cost === 'number' && cost > 0) parts.push(`$${cost.toFixed(2)}`);

  return parts.join('  ·  ') || 'claude';
}
