// 設定の読み書き。Electron に依存させない（headless から同じものを使う）。
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.homedir(), '.cc-overlay');
const FILE = path.join(DIR, 'config.json');

const DEFAULTS = {
  port: 7777,
  // バーの見た目
  barHeight: 38,          // ウィンドウ高さ(px)。マスコットはこれに合わせて縮む
  position: 'top',        // 'top' | 'bottom'
  // 画面上端に置くと、最大化したウィンドウの最小化/最大化/閉じるボタンに被る。
  // その分だけウィンドウ自体を右端から縮める（クリック透過では見えなくなる問題が
  // 解決しないので、物理的に避ける）。Windows 11 のキャプションボタンは
  // 46px × 3 = 138px なので既定は 150。position が bottom のときは効かない。
  reserveRight: 150,
  displayIndex: -1,       // -1 = プライマリ。それ以外は screen.getAllDisplays() の添字
  slabAlpha: 0.90,        // 下地の濃さ。0 で完全透明、1 で不透明
  idleOpacity: 0.86,      // 待機中は少しだけ落とす
  activeOpacity: 1.0,
  // 状態
  staleSessionMs: 45 * 60 * 1000,   // これだけ無音なら死んだセッションとみなす
  showWhenAsleep: true,             // セッションが無いときもバーを出すか
  showPrompt: true,                 // 依頼内容をバーに出すか（画面共有時は切る）
  // 効果音。音源ファイルは持たず Web Audio で合成している（src/renderer/sound.js）
  sound: {
    enabled: true,
    volume: 0.35,
    cues: { approval: true, done: true, error: true, wake: false, sleep: false },
  },
  locale: 'ja',
};

function read() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    // sound は入れ子なので浅いマージだと cues が丸ごと欠ける
    return {
      ...DEFAULTS,
      ...raw,
      sound: {
        ...DEFAULTS.sound,
        ...(raw.sound || {}),
        cues: { ...DEFAULTS.sound.cues, ...((raw.sound && raw.sound.cues) || {}) },
      },
    };
  } catch {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}

function write(patch) {
  const next = { ...read(), ...patch };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

// レンダラに渡す見た目まわりだけの部分集合
function display(cfg) {
  const c = cfg || read();
  return {
    slabAlpha: c.slabAlpha,
    idleOpacity: c.idleOpacity,
    activeOpacity: c.activeOpacity,
    barHeight: c.barHeight,
    reserveRight: c.position === 'top' ? (c.reserveRight || 0) : 0,
    showPrompt: c.showPrompt !== false,
    sound: c.sound,
  };
}

module.exports = { read, write, display, DEFAULTS, FILE, DIR };
