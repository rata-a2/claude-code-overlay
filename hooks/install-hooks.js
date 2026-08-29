// ~/.claude/settings.json にフックと statusLine を入れる / 外す。
//
//   node hooks/install-hooks.js                既定は dry-run。差分を出すだけ
//   node hooks/install-hooks.js --apply        実際に書き込む（バックアップを取る）
//   node hooks/install-hooks.js --uninstall --apply
//
//   --command        http フックではなくコマンドフック(async)を使う
//   --port 7777      ポート
//   --no-statusline  statusLine には触らない
//
// 既存のフックは消さない。cc-overlay 由来のものだけを入れ替える。
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const APPLY = has('--apply');
const UNINSTALL = has('--uninstall');
const USE_COMMAND = has('--command');
const DO_STATUSLINE = !has('--no-statusline');
const PORT = parseInt(val('--port', process.env.CC_OVERLAY_PORT || '7777'), 10);

const URL_E = `http://127.0.0.1:${PORT}/e`;
const HOOK_POST = path.join(ROOT, 'hooks', 'hook-post.js');
const STATUSLINE = path.join(ROOT, 'hooks', 'statusline.js');

// 監視するイベント。
// Notification は matcher を付けない: 通知種別の表記に依存すると取りこぼしたときに
// 承認待ちの保険が黙って消える。受け取ってから machine.js 側で絞る。
const EVENTS = [
  ['SessionStart', null],
  ['SessionEnd', null],
  ['UserPromptSubmit', null],
  ['PreToolUse', '*'],
  ['PostToolUse', '*'],
  ['PostToolUseFailure', '*'],
  ['PermissionRequest', '*'],
  ['PermissionDenied', '*'],
  ['Notification', null],
  ['Stop', null],
  ['StopFailure', null],
];

function ourHook() {
  if (USE_COMMAND) {
    return {
      type: 'command',
      command: `node "${HOOK_POST}"`,
      async: true,          // ツール呼び出しごとに Node 起動を待たされないように
      timeout: 5,
    };
  }
  return {
    type: 'http',
    url: URL_E,
    // 既定の 600 秒のままだと、サーバが応答しないときに待たされる
    timeout: 5,
  };
}

// cc-overlay が入れたものかどうか
function isOurs(h) {
  if (!h || typeof h !== 'object') return false;
  if (h.type === 'http' && typeof h.url === 'string') return /127\.0\.0\.1:\d+\/e$/.test(h.url);
  if (h.type === 'command' && typeof h.command === 'string') return h.command.includes('hook-post.js');
  return false;
}

function build(settings) {
  const next = JSON.parse(JSON.stringify(settings));
  next.hooks = next.hooks && typeof next.hooks === 'object' ? next.hooks : {};

  for (const [event, matcher] of EVENTS) {
    const groups = Array.isArray(next.hooks[event]) ? next.hooks[event] : [];
    // 自分が過去に入れたものを取り除く
    const kept = groups
      .map((g) => {
        if (!g || !Array.isArray(g.hooks)) return g;
        const hooks = g.hooks.filter((h) => !isOurs(h));
        return hooks.length ? { ...g, hooks } : null;
      })
      .filter(Boolean);

    if (!UNINSTALL) {
      const group = matcher ? { matcher, hooks: [ourHook()] } : { hooks: [ourHook()] };
      kept.push(group);
    }

    if (kept.length) next.hooks[event] = kept;
    else delete next.hooks[event];
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;

  if (DO_STATUSLINE) {
    const mine = `node "${STATUSLINE}"`;
    const cur = next.statusLine;
    if (UNINSTALL) {
      if (cur && typeof cur.command === 'string' && cur.command.includes('statusline.js')) delete next.statusLine;
    } else if (!cur) {
      next.statusLine = { type: 'command', command: mine, padding: 0 };
    } else if (typeof cur.command === 'string' && cur.command.includes('statusline.js')) {
      next.statusLine = { type: 'command', command: mine, padding: cur.padding ?? 0 };
    }
    // 既に別の statusLine がある場合は触らない。あとで警告する
  }

  return next;
}

function main() {
  let before = {};
  let existed = false;
  try {
    before = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
    existed = true;
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error(`${SETTINGS} を JSON として読めませんでした: ${e.message}`);
      console.error('壊れた設定を上書きしたくないので中止します。');
      process.exit(1);
    }
  }

  const after = build(before);

  const keys = ['hooks', 'statusLine'];
  const changed = keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));

  console.log(`settings: ${SETTINGS}${existed ? '' : '  (新規作成)'}`);
  console.log(`transport: ${USE_COMMAND ? 'command hook (async)' : 'http hook'}   port: ${PORT}`);
  console.log(`mode: ${UNINSTALL ? 'uninstall' : 'install'}${APPLY ? '' : '   *** dry-run（書き込みません）***'}\n`);

  if (!changed.length) {
    console.log('変更はありません。');
    return;
  }

  for (const k of changed) {
    console.log(`--- ${k} (現在) ---`);
    console.log(before[k] === undefined ? '(なし)' : JSON.stringify(before[k], null, 2));
    console.log(`+++ ${k} (適用後) +++`);
    console.log(after[k] === undefined ? '(なし)' : JSON.stringify(after[k], null, 2));
    console.log('');
  }

  if (DO_STATUSLINE && !UNINSTALL && before.statusLine &&
      !String(before.statusLine.command || '').includes('statusline.js')) {
    console.log('注意: すでに別の statusLine が設定されているので触りませんでした。');
    console.log('      コンテキスト% を出すには hooks/statusline.js を既存スクリプトから');
    console.log('      呼ぶか、既存の内容を統合してください。\n');
  }

  if (!APPLY) {
    console.log('適用するには --apply を付けて実行してください:');
    console.log(`  node "${path.join(ROOT, 'hooks', 'install-hooks.js')}" ${argv.join(' ')} --apply`);
    return;
  }

  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  if (existed) {
    const bak = SETTINGS + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(SETTINGS, bak);
    console.log('バックアップ: ' + bak);
  }
  fs.writeFileSync(SETTINGS, JSON.stringify(after, null, 2) + '\n', 'utf8');
  console.log('書き込みました。既存の Claude Code セッションには次回起動から反映されます。');
}

main();
