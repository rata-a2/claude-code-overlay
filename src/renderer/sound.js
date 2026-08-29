// 効果音。音源ファイルは持たず、Web Audio でその場で合成する。
// ファイルを配らずに済むし、音色・長さ・音量を数値だけで直せる。
//
// 設計方針:
//   - 短く（400ms以内）。長い音は作業の邪魔になる
//   - 正弦波 + 2倍音を少し。矩形波系は耳に刺さる
//   - 立ち上がり6ms・指数減衰。これが無いとプツッとクリックノイズが出る
//   - 承認待ちだけは上行（注意を引く）。完了は明るく、エラーは下行で低め
window.CCSound = (() => {
  'use strict';

  // f=周波数 t=開始秒 d=長さ秒 g=音量 h=2倍音の量
  const CUES = {
    // 承認待ち: D major を駆け上がる。一番目立たせたい。
    // 3音が重なるので、単音の gain をそのまま足すと 1.0 を超えて歪む。
    // 合計のピークが 0.95 前後になるように抑えてある（audition.html で測れる）
    approval: [
      { f: 587.33, t: 0.00, d: 0.30, g: 0.62, h: 0.22 },
      { f: 739.99, t: 0.075, d: 0.30, g: 0.62, h: 0.22 },
      { f: 880.00, t: 0.15, d: 0.42, g: 0.72, h: 0.26 },
    ],
    // 完了: 4度上がって終わる。短く、満足感だけ残す
    done: [
      { f: 783.99, t: 0.00, d: 0.24, g: 0.56, h: 0.18 },
      { f: 1046.50, t: 0.085, d: 0.34, g: 0.62, h: 0.20 },
    ],
    // エラー: 低く下行。うるさくしない（頻発すると鬱陶しいので）
    error: [
      { f: 392.00, t: 0.00, d: 0.22, g: 0.48, h: 0.30, type: 'triangle' },
      { f: 311.13, t: 0.11, d: 0.32, g: 0.48, h: 0.30, type: 'triangle' },
    ],
    // 起動: 単発の軽い合図
    wake: [
      { f: 880.00, t: 0.00, d: 0.18, g: 0.45, h: 0.15 },
    ],
    // 終了: 静かに下りる
    sleep: [
      { f: 1046.50, t: 0.00, d: 0.16, g: 0.34, h: 0.10 },
      { f: 783.99, t: 0.07, d: 0.16, g: 0.34, h: 0.10 },
      { f: 587.33, t: 0.14, d: 0.30, g: 0.34, h: 0.10 },
    ],
  };

  const ATTACK = 0.006;

  // ctx に音を組み立てる。live でも OfflineAudioContext でも同じものを使う
  function schedule(ctx, dest, kind, t0) {
    const notes = CUES[kind];
    if (!notes) return t0;
    let end = t0;
    for (const n of notes) {
      const start = t0 + n.t;
      const stop = start + n.d;
      const voice = (freq, gain, type) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = type || 'sine';
        o.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.linearRampToValueAtTime(gain, start + ATTACK);
        g.gain.exponentialRampToValueAtTime(0.0001, stop);
        o.connect(g).connect(dest);
        o.start(start);
        o.stop(stop + 0.02);
      };
      voice(n.f, n.g, n.type);
      if (n.h) voice(n.f * 2, n.g * n.h, 'sine');   // 2倍音を少し足すと鐘っぽくなる
      if (stop > end) end = stop;
    }
    return end;
  }

  // --- 再生 ---------------------------------------------------------------
  let ctx = null;
  let master = null;
  let volume = 0.35;
  let enabled = true;
  let allow = { approval: true, done: true, error: true, wake: false, sleep: false };
  const lastAt = new Map();
  const MIN_GAP_MS = 1200;      // 同じ音の連打を防ぐ

  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
    return ctx;
  }

  function play(kind, force) {
    if (!enabled && !force) return false;
    if (!force && !allow[kind]) return false;
    if (!CUES[kind]) return false;
    const now = Date.now();
    if (!force && now - (lastAt.get(kind) || 0) < MIN_GAP_MS) return false;
    lastAt.set(kind, now);

    const c = ensure();
    if (!c) return false;
    // オーバーレイは操作されないので、ブラウザ既定だと suspended のまま。
    // Electron 側は autoplay-policy スイッチで解除してある（main.js 参照）
    if (c.state === 'suspended') c.resume().catch(() => {});
    schedule(c, master, kind, c.currentTime + 0.02);
    return true;
  }

  function configure(s) {
    if (!s) return;
    if (typeof s.enabled === 'boolean') enabled = s.enabled;
    if (typeof s.volume === 'number') {
      volume = Math.max(0, Math.min(1, s.volume));
      if (master) master.gain.value = volume;
    }
    if (s.cues && typeof s.cues === 'object') allow = { ...allow, ...s.cues };
  }

  // --- 検証用 -------------------------------------------------------------
  // 実際に鳴らさずに波形を作る。無音になっていないかを機械的に確かめられる。
  async function pcm(kind, rate = 44100) {
    const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OC || !CUES[kind]) return null;
    const oc = new OC(1, Math.ceil(rate * 1.2), rate);
    const g = oc.createGain();
    g.gain.value = 1;                 // 波形を見たいので master の音量は掛けない
    g.connect(oc.destination);
    const end = schedule(oc, g, kind, 0);
    const buf = await oc.startRendering();
    return { data: buf.getChannelData(0), rate, scheduledEnd: end };
  }

  async function render(kind) {
    const r = await pcm(kind);
    if (!r) return null;
    let peak = 0;
    let last = 0;
    for (let i = 0; i < r.data.length; i++) {
      const a = Math.abs(r.data[i]);
      if (a > peak) peak = a;
      if (a > 0.0005) last = i;
    }
    return {
      kind, peak, scheduledEnd: r.scheduledEnd,
      audibleSec: last / r.rate, notes: CUES[kind].length,
    };
  }

  return {
    play, configure, render, pcm,
    kinds: () => Object.keys(CUES),
    state: () => (ctx ? ctx.state : 'none'),
  };
})();
