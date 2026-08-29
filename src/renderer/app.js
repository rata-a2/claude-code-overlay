// レンダラ。サーバの SSE を購読して描くだけ。状態の判断は一切しない。
// Electron でも普通のブラウザでも同じ URL(/ui/) を開いて同じものが出る。
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const bar = $('bar');
  const el = {
    mascot: $('mascot'), label: $('label'),
    tool: $('tool'), toolName: $('toolName'), toolBrief: $('toolBrief'),
    what: $('what'), sname: $('sname'), place: $('place'), ask: $('ask'),
    pr: $('pr'), diff: $('diff'), diffAdd: $('diffAdd'), diffDel: $('diffDel'),
    trail: $('trail'), peers: $('peers'),
    gauge: $('gauge'), gaugeFill: $('gaugeFill'), gaugeNum: $('gaugeNum'),
    limit: $('limit'), limitFill: $('limitFill'), limitNum: $('limitNum'), limitReset: $('limitReset'),
    cost: $('cost'), elapsed: $('elapsed'),
    badges: $('badges'), model: $('model'), conn: $('conn'),
  };

  let STATES = null;
  const videos = new Map();
  let current = null;
  let snap = null;
  let showPrompt = true;

  // ---------------------------------------------------------------- 素材
  // 9状態ぶんの video を最初に全部作って置いておく。合計 348KB なので
  // 差し替えのたびに読みに行くより、止めておいて切り替えるほうが安い。
  async function loadStates() {
    const res = await fetch('/assets/mascot/states.json', { cache: 'force-cache' });
    STATES = await res.json();
    for (const [name, def] of Object.entries(STATES.states)) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.loop = !!def.loop;
      v.src = '/assets/mascot/' + def.webm;
      v.dataset.state = name;
      el.mascot.appendChild(v);
      videos.set(name, v);
    }
  }

  function showMascot(name) {
    if (!videos.has(name) || current === name) return;
    const next = videos.get(name);
    const prev = current ? videos.get(current) : null;
    next.classList.add('on');
    // 一発アニメは必ず頭から。ループは続きから流して繋ぎを目立たせない
    if (!next.loop) next.currentTime = 0;
    const p = next.play();
    if (p && p.catch) p.catch(() => {});
    if (prev) {
      prev.classList.remove('on');
      // クロスフェードが終わってから止める
      setTimeout(() => { if (current !== prev.dataset.state) prev.pause(); }, 160);
    }
    current = name;
  }

  // ---------------------------------------------------------------- 描画
  function fmtElapsed(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return m + ':' + String(s % 60).padStart(2, '0');
  }

  function gaugeColor(pct) {
    if (pct >= 90) return '#F4614A';
    if (pct >= 75) return '#F5B94F';
    return '#6FD3D9';
  }

  function fmtTokens(n) {
    if (!Number.isFinite(n)) return '';
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'k';
    return String(n);
  }

  // resets_at は epoch 秒。あと何分で枠が戻るか
  function fmtUntil(epochSec) {
    if (!Number.isFinite(epochSec)) return '';
    const ms = epochSec * 1000 - Date.now();
    if (ms <= 0) return '';
    const m = Math.round(ms / 60000);
    if (m < 60) return m + '分';
    return Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0');
  }

  function setGauge(box, fill, numEl, pct, colorFn, title) {
    if (typeof pct !== 'number') { box.hidden = true; return; }
    box.hidden = false;
    fill.style.transform = `scaleX(${Math.min(1, Math.max(0, pct / 100))})`;
    fill.style.setProperty('--gauge', colorFn(pct));
    numEl.textContent = Math.round(pct) + '%';
    if (title) box.title = title;
  }

  const PR_COLOR = {
    approved: ['#4FC96A', '#8FE0A2'],
    changes_requested: ['#F4614A', '#F5A99C'],
    pending: ['#F5B94F', '#F0D3A0'],
    draft: ['#7E8898', '#A9B2C1'],
  };

  function render(s) {
    snap = s;
    const lead = s.lead;

    bar.dataset.state = s.state;
    bar.style.setProperty('--accent', s.accent);
    el.label.textContent = s.label || s.state;
    showMascot(s.state);

    // ツール
    const tool = lead && lead.tool;
    if (tool && tool.name) {
      el.tool.hidden = false;
      el.toolName.textContent = tool.name;
      el.toolBrief.textContent = tool.brief || '';
      el.toolBrief.hidden = !tool.brief;
    } else {
      el.tool.hidden = true;
    }

    // どのセッションか。session_name が付いていればそれが一番わかりやすい
    const sname = lead && lead.sessionName;
    const place = lead && (lead.branch ? (lead.repo || lead.dir) + '@' + lead.branch
                                       : (lead.repo || lead.dir));
    if (sname || place) {
      el.what.hidden = false;
      el.sname.textContent = sname || place || '';
      el.sname.hidden = !(sname || place);
      el.place.textContent = sname ? (place || '') : '';
      el.place.hidden = !(sname && place);
    } else {
      el.what.hidden = true;
    }

    // そのターンの依頼。画面共有で見せたくないこともあるので設定で切れる
    if (showPrompt && lead && lead.prompt) {
      el.ask.hidden = false;
      el.ask.textContent = lead.prompt;
      el.ask.title = lead.prompt;
    } else {
      el.ask.hidden = true;
    }

    // PR / MR
    if (lead && lead.pr) {
      el.pr.hidden = false;
      const kind = lead.pr.kind === 'mr' ? '!' : '#';
      el.pr.textContent = kind + lead.pr.number;
      const c = PR_COLOR[lead.pr.state] || [null, null];
      el.pr.style.setProperty('--pr-line', c[0] || '');
      el.pr.style.setProperty('--pr-ink', c[1] || '');
      el.pr.title = 'PR ' + lead.pr.number + (lead.pr.state ? ' — ' + lead.pr.state : '');
    } else {
      el.pr.hidden = true;
    }

    // 増減行数
    const add = lead && lead.linesAdded;
    const del = lead && lead.linesRemoved;
    if (add || del) {
      el.diff.hidden = false;
      el.diffAdd.textContent = '+' + (add || 0);
      el.diffDel.textContent = '−' + (del || 0);
    } else {
      el.diff.hidden = true;
    }

    // ツール履歴。左が古く右が新しい
    const trail = (lead && lead.trail) || [];
    if (trail.length) {
      el.trail.hidden = false;
      el.trail.innerHTML = '';
      // row-reverse なので新しい順に入れる。入りきらない古いものは左で切れる
      for (const step of trail.slice().reverse()) {
        const n = document.createElement('span');
        n.className = 'step ' + step.status;
        n.textContent = step.name;
        if (step.brief) n.title = step.name + ' · ' + step.brief;
        el.trail.appendChild(n);
      }
    } else {
      el.trail.hidden = true;
    }

    // 他セッション（先頭以外）。クリックでそのセッションに切り替わる
    const others = s.sessions.slice(1);
    if (others.length) {
      el.peers.hidden = false;
      el.peers.innerHTML = '';
      for (const o of others.slice(0, 5)) {
        const accent = (STATES && STATES.states[o.state] && STATES.states[o.state].accent) || '#6FD3D9';
        const chip = document.createElement('span');
        chip.className = 'peer' + (o.state === 'approval' || o.state === 'error' ? ' hot' : '');
        chip.style.setProperty('--dot', accent);
        chip.title = `${o.sessionName || o.dir || o.short} — ${o.label}\nクリックでこのセッションを表示`;
        chip.dataset.session = o.id;
        const dot = document.createElement('span');
        dot.className = 'dot';
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = o.dir || o.short;
        chip.append(dot, who);
        el.peers.appendChild(chip);
      }
    } else {
      el.peers.hidden = true;
    }

    // 固定中の目印。承認待ちに割り込まれているときは色を変える
    bar.classList.toggle('pinned', !!s.pinned);
    bar.classList.toggle('pin-overridden', !!s.pinOverridden);
    el.what.title = [
      lead && lead.sessionName, lead && lead.cwd,
      s.pinned ? (s.pinOverridden ? '固定中（承認待ちに割り込まれています）' : '固定中 — クリックで自動に戻す') : null,
    ].filter(Boolean).join('\n');

    // コンテキスト
    const tk = lead && fmtTokens(lead.inputTokens);
    setGauge(el.gauge, el.gaugeFill, el.gaugeNum, lead && lead.contextPct, gaugeColor,
      tk ? `コンテキスト ${tk} / ${fmtTokens(lead.contextSize)}` : 'コンテキスト使用率');

    // 5時間枠。枠のほうは赤くしすぎない（止まるわけではないので）
    setGauge(el.limit, el.limitFill, el.limitNum, lead && lead.fiveHourPct,
      (p) => (p >= 90 ? '#F4614A' : p >= 70 ? '#F5B94F' : '#8FA0C4'), '5時間枠');
    if (!el.limit.hidden) {
      const until = fmtUntil(lead.fiveHourResetsAt);
      el.limitReset.textContent = until ? '↺' + until : '';
      if (typeof lead.sevenDayPct === 'number') {
        el.limit.title = `5時間枠 ${Math.round(lead.fiveHourPct)}% / 週枠 ${Math.round(lead.sevenDayPct)}%`;
      }
    }

    // コスト
    if (lead && typeof lead.costUsd === 'number' && lead.costUsd > 0) {
      el.cost.hidden = false;
      el.cost.textContent = '$' + lead.costUsd.toFixed(2);
    } else {
      el.cost.hidden = true;
    }

    // セッションの設定。既定と違うものだけ出す
    const badges = [];
    if (lead) {
      if (lead.agent) badges.push([lead.agent, true]);
      if (lead.effort && lead.effort !== 'medium') badges.push([lead.effort, true]);
      if (lead.fastMode) badges.push(['fast', true]);
      if (lead.outputStyle && !/^default$/i.test(lead.outputStyle)) badges.push([lead.outputStyle, false]);
    }
    if (badges.length) {
      el.badges.hidden = false;
      el.badges.innerHTML = '';
      for (const [text, hi] of badges) {
        const b = document.createElement('span');
        b.className = 'badge' + (hi ? ' hi' : '');
        b.textContent = text;
        el.badges.appendChild(b);
      }
    } else {
      el.badges.hidden = true;
    }

    // モデル
    if (lead && lead.model) {
      el.model.hidden = false;
      el.model.textContent = lead.model;
      el.model.title = lead.version ? 'Claude Code ' + lead.version : '';
    } else {
      el.model.hidden = true;
    }

    tick();
  }

  // 経過時間だけは毎秒。DOM は textContent 一箇所しか触らない
  function tick() {
    const lead = snap && snap.lead;
    const from = lead && (lead.turnStartedAt || (lead.state === 'working' || lead.state === 'thinking' || lead.state === 'approval' ? lead.stateSince : null));
    if (from) {
      el.elapsed.hidden = false;
      el.elapsed.textContent = fmtElapsed(Date.now() - from);
    } else {
      el.elapsed.hidden = true;
    }
  }
  setInterval(tick, 1000);

  // ---------------------------------------------------------------- 設定
  // 濃さはモニタと壁紙で最適が変わる。トレイから変えたら再起動せずに反映する。
  function applyConfig(c) {
    if (!c) return;
    if (c.sound && window.CCSound) window.CCSound.configure(c.sound);
    if (typeof c.showPrompt === 'boolean') {
      showPrompt = c.showPrompt;
      if (snap) render(snap);
    }
    const root = document.documentElement.style;
    if (typeof c.reserveRight === 'number') {
      root.setProperty('--bar-round-r', c.reserveRight > 0 ? '8px' : '0');
    }
    if (typeof c.slabAlpha === 'number') root.setProperty('--slab-a', String(c.slabAlpha));
    if (typeof c.idleOpacity === 'number') root.setProperty('--idle-opacity', String(c.idleOpacity));
    if (typeof c.activeOpacity === 'number') root.setProperty('--active-opacity', String(c.activeOpacity));
  }

  // ---------------------------------------------------------------- 接続
  let es = null;
  function connect() {
    if (es) es.close();
    es = new EventSource('/events');
    es.addEventListener('state', (e) => {
      el.conn.classList.remove('down');
      try { render(JSON.parse(e.data)); } catch {}
    });
    es.addEventListener('config', (e) => {
      try { applyConfig(JSON.parse(e.data)); } catch {}
    });
    // 効果音。どのセッションの遷移でも鳴る（承認待ちを取りこぼさないため）
    es.addEventListener('cue', (e) => {
      try {
        const c = JSON.parse(e.data);
        if (!window.CCSound) return;
        const played = window.CCSound.play(c.kind);
        // 「音が鳴らない」を後から切り分けられるように状態を残す。
        // AudioContext が suspended のままだと Chromium が音を出さない
        fetch('/diag', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audio: window.CCSound.state(), lastCue: c.kind, played,
            electron: !!window.overlay,
          }),
        }).catch(() => {});
      } catch {}
    });
    es.addEventListener('open', () => el.conn.classList.remove('down'));
    es.addEventListener('error', () => {
      el.conn.classList.add('down');
      // EventSource は自動再接続する。閉じられていたときだけ張り直す
      if (es.readyState === EventSource.CLOSED) setTimeout(connect, 1500);
    });
  }

  fetch('/config').then((r) => r.json()).then(applyConfig).catch(() => {});

  loadStates()
    .then(() => { showMascot('asleep'); connect(); })
    .catch((e) => {
      el.label.textContent = 'asset error';
      console.error(e);
    });

  // ---------------------------------------------------------- 操作
  const pin = (id) =>
    fetch('/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: id }),
    }).catch(() => {});

  // 他セッションのチップをクリックするとそこへ切り替わる。
  // マスコットか固定中のセッション名をクリックすると自動（優先度順）に戻る。
  bar.addEventListener('click', (e) => {
    const chip = e.target.closest && e.target.closest('.peer');
    if (chip && chip.dataset.session) { pin(chip.dataset.session); return; }
    if (e.target.closest && (e.target.closest('.mascot') || e.target.closest('.what'))) {
      if (snap && snap.pinned) pin(null);
    }
  });

  // ---------------------------------------------- クリック透過との両立
  // 既定はクリック透過。操作要素の上に来たときだけ主プロセスに拾わせる。
  //
  // ここに入れるのは「クリックで実際になにか起きる」ものだけにする。
  // tooltip を出したいだけの要素まで入れると、その上ではクリックが背後に
  // 抜けなくなり、裏のアプリのボタンが押せなくなる。
  if (window.overlay && window.overlay.setInteractive) {
    let interactive = false;
    const hot = () => {
      const ns = [el.peers];                       // クリックでセッションを切り替える
      if (snap && snap.pinned) ns.push(el.mascot, el.what);   // クリックで固定解除
      return ns.filter((n) => n && !n.hidden);
    };
    window.addEventListener('mousemove', (e) => {
      const over = hot().some((n) => {
        const r = n.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      });
      if (over !== interactive) {
        interactive = over;
        window.overlay.setInteractive(over);
      }
    });
  }
})();
