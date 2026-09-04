// Electron メイン。ローカルサーバと状態機械を同居させる。常駐サービスもプロセス間通信も要らない。
// レンダラは http://127.0.0.1:PORT/ui/ を読む。プロセス間通信もサービス常駐も要らない。
const path = require('path');
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, shell, dialog, nativeImage, globalShortcut } = require('electron');

const config = require('./config');
const { Machine } = require('./machine');
const { createServer, listen } = require('./server');

const ROOT = path.join(__dirname, '..');
let cfg = config.read();

let win = null;
let tray = null;
let machine = null;
let server = null;
let lastState = 'asleep';

// 濃さのプリセット。壁紙とモニタで最適が変わるので数値より段階で選ばせる
const DENSITY = [
  { label: '控えめ', slabAlpha: 0.68, idleOpacity: 0.70 },
  { label: '標準', slabAlpha: 0.90, idleOpacity: 0.86 },
  { label: 'はっきり', slabAlpha: 1.00, idleOpacity: 0.94 },
  { label: '不透明', slabAlpha: 1.00, idleOpacity: 1.00 },
];

// enable-transparent-visuals は Linux 向けの回避策で、Windows では要らない。
// GPU の初期化まわりに触るスイッチなので、不要なら付けない。
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-transparent-visuals');
}
// 非フォーカスでも rAF を落とさない。これが無いと他アプリを触った瞬間に
// マスコットが 1fps になる
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// オーバーレイはクリックされないので、既定のままだと効果音の AudioContext が
// suspended のまま解除されない
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) win.showInactive(); });
  app.whenReady().then(boot);
}

// ------------------------------------------------------------------ 起動
async function boot() {
  machine = new Machine({ staleSessionMs: cfg.staleSessionMs });
  server = createServer(machine);

  try {
    await listen(server, cfg.port);
  } catch (e) {
    const msg = e.code === 'EADDRINUSE'
      ? `ポート ${cfg.port} が使用中です。cc-overlay がすでに起動しているか、\n別のアプリが使っています。`
      : String(e.message || e);
    dialog.showErrorBox('cc-overlay', msg);
    app.quit();
    return;
  }

  createWindow();
  createTray();

  // 実際のウィンドウ位置を外から確かめられるようにしておく。
  // 「ボタンに被る」系の切り分けはこれが無いと目視しかできない
  server.windowInfo = () => {
    if (!win || win.isDestroyed()) return null;
    const a = targetDisplay().workArea;
    const b = win.getBounds();
    return {
      bounds: b,
      workArea: a,
      reservedRight: a.x + a.width - (b.x + b.width),
      visible: win.isVisible(),
    };
  };

  machine.on('change', onStateChange);

  // モニタ構成が変わったら置き直す
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(ev, () => placeWindow());
  }

  // 出しっぱなしのバーなので、隠せる手段は用意しておく
  try { globalShortcut.register('Control+Alt+O', toggleVisible); } catch {}

  console.log(`[cc-overlay] http://127.0.0.1:${cfg.port}/ui/`);
}

function targetDisplay() {
  const all = screen.getAllDisplays();
  if (cfg.displayIndex >= 0 && all[cfg.displayIndex]) return all[cfg.displayIndex];
  return screen.getPrimaryDisplay();
}

function bounds() {
  const d = targetDisplay();
  const a = d.workArea;      // タスクバーを避ける
  const h = Math.max(24, Math.min(200, cfg.barHeight));
  // 画面上端だと最大化ウィンドウのキャプションボタン（最小化/最大化/閉じる）に
  // 被る。クリック透過にしていてもボタンが見えなくなるので、幅を縮めて避ける。
  const reserve = cfg.position === 'top'
    ? Math.max(0, Math.min(600, cfg.reserveRight || 0))
    : 0;
  return {
    x: a.x,
    y: cfg.position === 'bottom' ? a.y + a.height - h : a.y,
    width: Math.max(320, a.width - reserve),
    height: h,
  };
}

function createWindow() {
  win = new BrowserWindow({
    ...bounds(),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,          // Windows ではこれで skipTaskbar も立つ
    skipTaskbar: true,
    alwaysOnTop: true,
    acceptFirstMouse: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,   // 必須。無いと非フォーカス時に rAF が絞られる
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  win.loadURL(`http://127.0.0.1:${cfg.port}/ui/`);
  win.once('ready-to-show', () => win.showInactive());

  // バー内のリンクは既定ブラウザへ
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

function placeWindow() {
  if (!win || win.isDestroyed()) return;
  win.setBounds(bounds());
  win.setAlwaysOnTop(true, 'screen-saver');
}

// ------------------------------------------------------------------ 状態
function onStateChange(snap) {
  if (snap.state === lastState) return;
  lastState = snap.state;

  if (tray) {
    tray.setImage(trayImage(snap.state === 'approval'));
    const lead = snap.lead;
    const detail = lead && lead.tool ? ` — ${lead.tool.name}` : '';
    tray.setToolTip(`cc-overlay — ${snap.label}${detail} (${snap.sessionCount})`);
  }

  if (!win || win.isDestroyed()) return;
  const hide = snap.state === 'asleep' && !cfg.showWhenAsleep;
  if (hide && win.isVisible()) win.hide();
  if (!hide && !win.isVisible()) win.showInactive();

  // 承認待ちは他の常時最前面ウィンドウにも埋もれてほしくないので押し直す
  if (snap.state === 'approval') win.setAlwaysOnTop(true, 'screen-saver');
}

// ------------------------------------------------------------------ トレイ
function trayImage(attention) {
  const f = path.join(ROOT, 'assets', attention ? 'tray-approval.png' : 'tray.png');
  return nativeImage.createFromPath(f).resize({ width: 16, height: 16 });
}

function createTray() {
  tray = new Tray(trayImage(false));
  tray.setToolTip('cc-overlay');
  refreshTrayMenu();
  tray.on('click', () => toggleVisible());
}

function refreshTrayMenu() {
  const displays = screen.getAllDisplays();
  const menu = Menu.buildFromTemplate([
    { label: `cc-overlay  ·  127.0.0.1:${cfg.port}`, enabled: false },
    { type: 'separator' },
    { label: '表示 / 非表示   Ctrl+Alt+O', click: toggleVisible },
    {
      label: '位置',
      submenu: [
        { label: '画面上部', type: 'radio', checked: cfg.position === 'top', click: () => setCfg({ position: 'top' }) },
        { label: '画面下部', type: 'radio', checked: cfg.position === 'bottom', click: () => setCfg({ position: 'bottom' }) },
      ],
    },
    {
      label: 'モニタ',
      submenu: [
        { label: 'プライマリ', type: 'radio', checked: cfg.displayIndex < 0, click: () => setCfg({ displayIndex: -1 }) },
        ...displays.map((d, i) => ({
          label: `${i + 1}: ${d.size.width}×${d.size.height}`,
          type: 'radio',
          checked: cfg.displayIndex === i,
          click: () => setCfg({ displayIndex: i }),
        })),
      ],
    },
    {
      label: '濃さ',
      submenu: DENSITY.map((d) => ({
        label: d.label,
        type: 'radio',
        checked: Math.abs(cfg.slabAlpha - d.slabAlpha) < 0.01,
        click: () => setCfg({ slabAlpha: d.slabAlpha, idleOpacity: d.idleOpacity }),
      })),
    },
    {
      label: '高さ',
      submenu: [32, 38, 44, 52, 64].map((h) => ({
        label: `${h} px`, type: 'radio', checked: cfg.barHeight === h, click: () => setCfg({ barHeight: h }),
      })),
    },
    {
      label: '右端を空ける（ウィンドウのボタン用）',
      enabled: cfg.position === 'top',
      submenu: [
        { label: '空けない', v: 0 },
        { label: '150 px — 最小化/最大化/閉じる', v: 150 },
        { label: '220 px — 余裕をみる', v: 220 },
        { label: '320 px — 拡張ボタンがあるアプリ用', v: 320 },
      ].map((o) => ({
        label: o.label,
        type: 'radio',
        checked: (cfg.reserveRight || 0) === o.v,
        click: () => setCfg({ reserveRight: o.v }),
      })),
    },
    {
      label: '依頼内容を出す',
      type: 'checkbox',
      checked: cfg.showPrompt !== false,
      click: (mi) => setCfg({ showPrompt: mi.checked }),
    },
    {
      label: '効果音',
      submenu: [
        {
          label: '鳴らす',
          type: 'checkbox',
          checked: cfg.sound.enabled !== false,
          click: (mi) => setSound({ enabled: mi.checked }),
        },
        { type: 'separator' },
        ...[['approval', '承認待ち'], ['done', '完了'], ['error', 'エラー'],
            ['wake', '起動'], ['sleep', '終了']].map(([k, label]) => ({
          label,
          type: 'checkbox',
          checked: !!cfg.sound.cues[k],
          click: (mi) => setSound({ cues: { ...cfg.sound.cues, [k]: mi.checked } }),
        })),
        { type: 'separator' },
        ...[0.15, 0.35, 0.6, 1.0].map((v) => ({
          label: '音量 ' + Math.round(v * 100) + '%',
          type: 'radio',
          checked: Math.abs(cfg.sound.volume - v) < 0.01,
          click: () => setSound({ volume: v }),
        })),
        { type: 'separator' },
        { label: '試聴ページを開く', click: () => shell.openExternal(`http://127.0.0.1:${cfg.port}/sound`) },
      ],
    },
    {
      label: '表示するセッション',
      submenu: sessionMenu(),
    },
    { type: 'separator' },
    { label: 'デバッグページを開く', click: () => shell.openExternal(`http://127.0.0.1:${cfg.port}/debug`) },
    { label: '設定ファイルを開く', click: () => shell.openPath(config.FILE) },
    { label: 'フックの設定方法', click: () => shell.openPath(path.join(ROOT, 'README.md')) },
    { type: 'separator' },
    { label: '終了', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

// トレイからセッションを選ぶ。バーの他セッションチップをクリックしても同じ。
function sessionMenu() {
  const snap = machine.snapshot();
  const items = [{
    label: '自動（優先度の高いもの）',
    type: 'radio',
    checked: !snap.pinned,
    click: () => { machine.setPin(null); refreshTrayMenu(); },
  }];
  if (!snap.sessions.length) {
    items.push({ label: '（セッションがありません）', enabled: false });
    return items;
  }
  items.push({ type: 'separator' });
  for (const s of snap.sessions) {
    items.push({
      label: `${s.sessionName || s.dir || s.short} — ${s.label}`,
      type: 'radio',
      checked: snap.pinned === s.id,
      click: () => { machine.setPin(s.id); refreshTrayMenu(); },
    });
  }
  return items;
}

function setSound(patch) {
  setCfg({ sound: { ...cfg.sound, ...patch } });
}

function setCfg(patch) {
  cfg = config.write(patch);
  placeWindow();
  refreshTrayMenu();
  // 再起動せずにバーへ反映する
  if (server) server.broadcast('config', config.display(cfg));
}

function toggleVisible() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) win.hide();
  else win.showInactive();
}

// ------------------------------------------------------------------ IPC
ipcMain.on('overlay:interactive', (_e, on) => {
  if (!win || win.isDestroyed()) return;
  win.setIgnoreMouseEvents(!on, { forward: true });
});

// ------------------------------------------------------------------ 終了
app.on('window-all-closed', () => { /* トレイ常駐なので落とさない */ });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (server) server.close();
  if (machine) machine.dispose();
});
