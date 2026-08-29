// コマンドフック用のフォールバック。
// http フックはアプリ未起動時に「接続失敗」の通知がトランスクリプトに出る。
// それがうるさい場合はこちらを async: true で使う。失敗しても黙って終わる。
const PORT = process.env.CC_OVERLAY_PORT || 7777;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  fetch(`http://127.0.0.1:${PORT}/e`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: raw || '{}',
    signal: AbortSignal.timeout(500),
  })
    .catch(() => {})
    .finally(() => process.exit(0));
});
process.stdin.on('error', () => process.exit(0));
setTimeout(() => process.exit(0), 1500).unref();
