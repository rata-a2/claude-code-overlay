// cc-overlay のショートカット(.lnk)を作る / 消す。
//
//   node scripts/shortcut.js                       既定は dry-run。予定を出すだけ
//   node scripts/shortcut.js --apply               プロジェクト直下に作る
//   node scripts/shortcut.js --desktop --apply     デスクトップに作る
//   node scripts/shortcut.js --startup --apply     スタートアップに入れて自動起動
//   node scripts/shortcut.js --startup --uninstall --apply   自動起動をやめる
//
// electron.exe を直接叩くショートカットなので、コンソールが一切出ない。
// .vbs は使わない —— VBScript は Windows 11 で非推奨だし、
// UTF-8 で書くと Shift-JIS として読まれてコメントが壊れる。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const ICO = path.join(ROOT, 'assets', 'cc-overlay.ico');
const NAME = 'cc-overlay.lnk';

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const UNINSTALL = argv.includes('--uninstall');

// 特殊フォルダは決め打ちできない。OneDrive を使っていると
// デスクトップが %USERPROFILE%\OneDrive\Desktop に移っていたりする。
// Windows 自身に訊く。失敗したら従来の場所にフォールバックする。
function specialFolder(name, fallback) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath(' +
    "'" + name + "')"], { encoding: 'utf8' });
  const p = (r.stdout || '').trim();
  return (r.status === 0 && p) ? p : fallback;
}

const where = argv.includes('--startup') ? 'startup'
  : argv.includes('--desktop') ? 'desktop'
  : 'root';

const DIR = where === 'startup'
  ? specialFolder('Startup', path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft',
      'Windows', 'Start Menu', 'Programs', 'Startup'))
  : where === 'desktop'
    ? specialFolder('Desktop', path.join(os.homedir(), 'Desktop'))
    : ROOT;
const LNK = path.join(DIR, NAME);

// --- アイコン -----------------------------------------------------------
// ICO は Vista 以降 PNG をそのまま入れられる。256px の PNG が既にあるので、
// 22バイトのヘッダを被せるだけでよい。
function ensureIcon() {
  if (fs.existsSync(ICO)) return true;
  const src = path.join(ROOT, 'assets', 'tray.png');
  if (!fs.existsSync(src)) return false;
  const png = fs.readFileSync(src);
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0);            // reserved
  head.writeUInt16LE(1, 2);            // type: 1 = icon
  head.writeUInt16LE(1, 4);            // 画像は1枚
  head.writeUInt8(0, 6);               // width  0 = 256
  head.writeUInt8(0, 7);               // height 0 = 256
  head.writeUInt8(0, 8);               // パレット無し
  head.writeUInt8(0, 9);               // reserved
  head.writeUInt16LE(1, 10);           // planes
  head.writeUInt16LE(32, 12);          // bit depth
  head.writeUInt32LE(png.length, 14);  // 画像のバイト数
  head.writeUInt32LE(22, 18);          // 画像の開始位置
  fs.writeFileSync(ICO, Buffer.concat([head, png]));
  return true;
}

// --- PowerShell ---------------------------------------------------------
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function createShortcut() {
  const ps = [
    '$w = New-Object -ComObject WScript.Shell',
    '$s = $w.CreateShortcut(' + q(LNK) + ')',
    '$s.TargetPath = ' + q(EXE),
    '$s.Arguments = ' + q('"' + ROOT + '"'),
    '$s.WorkingDirectory = ' + q(ROOT),
    fs.existsSync(ICO) ? '$s.IconLocation = ' + q(ICO + ',0') : '',
    '$s.Description = ' + q('Claude Code のステータスを画面上部に出す'),
    '$s.Save()',
  ].filter(Boolean).join('; ');

  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error('ショートカットを作れませんでした:');
    console.error((r.stderr || r.stdout || '').trim());
    process.exit(1);
  }
}

// --- main ---------------------------------------------------------------
function main() {
  const label = { root: 'プロジェクト直下', desktop: 'デスクトップ', startup: 'スタートアップ（自動起動）' }[where];
  console.log('置き場所  : ' + label);
  console.log('            ' + LNK);
  console.log('起動する  : ' + EXE);
  console.log('作業ディレクトリ: ' + ROOT);
  console.log('モード    : ' + (UNINSTALL ? '削除' : '作成') +
              (APPLY ? '' : '   *** dry-run（書き込みません）***'));
  console.log('');

  if (!UNINSTALL && !fs.existsSync(EXE)) {
    console.error('Electron が見つかりません: ' + EXE);
    console.error('先に npm install を実行してください。');
    process.exit(1);
  }
  if (!fs.existsSync(DIR)) {
    console.error('置き場所がありません: ' + DIR);
    process.exit(1);
  }

  if (UNINSTALL) {
    if (!fs.existsSync(LNK)) { console.log('ありません。なにもしません。'); return; }
    if (!APPLY) { console.log('このファイルを消します。'); }
  } else if (fs.existsSync(LNK)) {
    console.log('すでにあります。上書きします。');
  }

  if (!APPLY) {
    console.log('\n実行するには --apply を付けてください:');
    console.log('  node "' + path.join(ROOT, 'scripts', 'shortcut.js') + '" ' +
                argv.concat('--apply').join(' '));
    return;
  }

  if (UNINSTALL) {
    fs.unlinkSync(LNK);
    console.log('消しました。' + (where === 'startup' ? '次回ログオンから起動しなくなります。' : ''));
    return;
  }

  ensureIcon();
  createShortcut();
  console.log('作りました。ダブルクリックで起動します。');
  if (where === 'startup') console.log('次回ログオンから自動で起動します。');
}

main();
