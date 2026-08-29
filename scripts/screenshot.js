// README 用の画像を実物から撮る。
//
//   1) オーバーレイを起動しておく（サーバが要る）
//   2) npx electron scripts/screenshot.js
//
// docs/bar.png に保存する。デザインを変えたら撮り直す。
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const PORT = process.env.CC_OVERLAY_PORT || 7777;
const OUT = path.join(__dirname, '..', 'docs', 'bar.png');
const WIDTH = 1800;   // 1560 を超えるとバッジまで出る
const HEIGHT = 524;   // 9状態ぶん

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.disableHardwareAcceleration();   // 撮影結果を環境で揺らさない

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    webPreferences: { offscreen: false, backgroundThrottling: false },
  });

  try {
    await win.loadURL(`http://127.0.0.1:${PORT}/ui/states.html?poster=1`);
  } catch (e) {
    console.error('サーバに繋がりません。先にオーバーレイを起動してください。');
    console.error(e.message);
    app.exit(1);
    return;
  }

  // webm のデコードとフォントの反映を待つ
  await new Promise((r) => setTimeout(r, 2500));

  const img = await win.capturePage();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, img.toPNG());
  const { width, height } = img.getSize();
  console.log(`saved ${OUT}  ${width}x${height}  ${(fs.statSync(OUT).size / 1024).toFixed(0)}KB`);
  app.exit(0);
});
