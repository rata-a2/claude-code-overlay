// セッションごとの状態を持ち、表示すべき1つの状態に畳み込む。
// Electron 非依存。EventEmitter で 'change' を投げる。
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');

const STATES = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'assets', 'mascot', 'states.json'), 'utf8')
);

// 同時に条件が立ったとき、数字が大きいほうが勝つ。承認待ちを最優先にする
const PRIORITY = {
  asleep: 0,
  idle: 20,
  sleep: 30,
  wake: 35,
  done: 40,
  thinking: 55,
  working: 60,
  error: 80,
  approval: 100,
};

const LABEL = {
  asleep: '休止中',
  sleep: '終了',
  wake: '起動',
  idle: '待機',
  thinking: '考え中',
  working: '作業中',
  approval: '承認待ち',
  done: '完了',
  error: 'エラー',
};

const TRAIL_MAX = 14;   // バーに出せるのはせいぜい 8 個。少し余裕を持たせる

// PreToolUse の tool_input から「なにをしているか」の一行を作る。
// バー上は幅が限られるので欲張らない。
function briefOf(toolName, input) {
  if (!input || typeof input !== 'object') return '';
  const cut = (s, n) => {
    s = String(s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  };
  const base = (p) => String(p).split(/[\\/]/).pop();
  switch (toolName) {
    case 'Bash':
    case 'PowerShell':
      return cut(input.command || '', 64);
    case 'Read':
    case 'Write':
    case 'NotebookEdit':
      return input.file_path ? base(input.file_path) : '';
    case 'Edit':
      return input.file_path ? base(input.file_path) : '';
    case 'Glob':
      return cut(input.pattern || '', 40);
    case 'Grep':
      return cut(input.pattern || '', 40);
    case 'WebFetch':
      try { return new URL(input.url).host; } catch { return cut(input.url || '', 40); }
    case 'WebSearch':
      return cut(input.query || '', 40);
    case 'Task':
    case 'Agent':
      return cut(input.description || input.subagent_type || '', 40);
    case 'Skill':
      return cut(input.skill || '', 40);
    default: {
      // MCP ツールは入力の形がまちまちなので、それらしいキーを順に見る
      for (const k of ['description', 'query', 'pattern', 'command', 'file_path',
                       'url', 'prompt', 'action', 'name', 'text']) {
        if (input[k]) return cut(k === 'file_path' ? base(input[k]) : input[k], 48);
      }
      return '';
    }
  }
}

// mcp__Claude_Browser__computer は長すぎてバーを潰す。
// サーバ名 / ツール名 に畳む。サーバ名が UUID のこともあるので頭で切る。
function displayTool(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(name || '');
  if (!m) return name || '';
  const server = m[1].length > 14 ? m[1].slice(0, 13) + '…' : m[1];
  return server + '/' + m[2];
}

// プロンプトはそのままだと長すぎるし改行も入る。1行に畳んで頭だけ見せる。
function shortPrompt(t) {
  if (!t || typeof t !== 'string') return null;
  const one = t.replace(/\s+/g, ' ').trim();
  if (!one) return null;
  return one.length > 160 ? one.slice(0, 159) + '…' : one;
}

// Notification / PermissionRequest まわりは表記ゆれがあるので広めに拾う
function looksLikeNeedsInput(ev) {
  const hay = [
    ev.notification_type, ev.type, ev.message, ev.title, ev.reason,
  ].filter(Boolean).join(' ').toLowerCase();
  if (!hay) return false;
  return /permission|approve|approval|idle_prompt|agent_needs_input|needs input|waiting for|confirm/.test(hay);
}

class Machine extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.staleMs = opts.staleSessionMs || 45 * 60 * 1000;
    this.sessions = new Map();
    this.log = [];                 // 直近イベント（デバッグ表示用）
    this.status = new Map();       // session_id -> statusLine の数値
    this._timers = new Map();
    this._snapshot = null;
    this.pinned = null;            // 手動で選んだ表示対象のセッション
    this._gc = setInterval(() => this._collect(), 15000);
    if (this._gc.unref) this._gc.unref();
  }

  dispose() {
    clearInterval(this._gc);
    for (const t of this._timers.values()) clearTimeout(t);
    this._timers.clear();
  }

  _session(id) {
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        id,
        state: 'idle',
        prevState: 'idle',
        cwd: null,
        tool: null,
        turnStartedAt: null,
        stateSince: Date.now(),
        updatedAt: Date.now(),
        ending: false,
        trail: [],          // このターンで呼んだツールの並び
        prompt: null,       // そのターンでユーザが頼んだこと
      };
      this.sessions.set(id, s);
    }
    return s;
  }

  // ターン内のツール履歴。「裏でなにをやっていたか」がこれで分かる。
  // 並列ツール呼び出しがあるので run は同時に複数あり得る。
  _trailPush(s, toolName, brief) {
    s.trail.push({ name: displayTool(toolName), brief: brief || '', status: 'run' });
    if (s.trail.length > TRAIL_MAX) s.trail.shift();
  }

  _trailMark(s, toolName, status) {
    const want = displayTool(toolName);
    let i = -1;
    for (let k = s.trail.length - 1; k >= 0; k--) {
      if (s.trail[k].status !== 'run') continue;
      if (s.trail[k].name === want) { i = k; break; }
      if (i < 0) i = k;                       // 名前が合うものが無ければ直近の run
    }
    if (i >= 0) { s.trail[i].status = status; return; }
    // PreToolUse を取り逃していた場合。失敗だけは残す価値がある
    if (status === 'fail') {
      this._trailPush(s, toolName, '');
      s.trail[s.trail.length - 1].status = 'fail';
    }
  }

  _clearTimer(id) {
    const t = this._timers.get(id);
    if (t) { clearTimeout(t); this._timers.delete(id); }
  }

  // 表示するセッションを固定する。null で自動（優先度順）に戻す。
  setPin(id) {
    this.pinned = id && this.sessions.has(id) ? id : null;
    this._emit();
    return this.pinned;
  }

  // 効果音の合図。状態そのものではなく「その瞬間」なので、
  // スナップショットには載せず一度きりのイベントとして投げる。
  // どのセッションの遷移でも鳴らす —— 承認待ちを取りこぼさないため。
  _cue(kind, s) {
    this.emit('cue', { kind, session: s.id, dir: baseName(s.cwd), at: Date.now() });
  }

  // ループ状態へ遷移
  _set(s, state) {
    this._clearTimer(s.id);
    if (s.state !== state) {
      s.prevState = s.state;
      s.state = state;
      s.stateSince = Date.now();
      if (state === 'approval' || state === 'error') this._cue(state, s);
    }
  }

  // 一発アニメへ遷移。尺が終わったら next へ（再生中に上位イベントが来たら
  // _set / _oneShot 側で _clearTimer されるので自然に中断される）
  _oneShot(s, state) {
    const changed = s.state !== state;
    this._set(s, state);
    if (changed && (state === 'done' || state === 'wake' || state === 'sleep')) this._cue(state, s);
    const def = STATES.states[state];
    const ms = (def && def.durationMs) || 800;
    const t = setTimeout(() => {
      this._timers.delete(s.id);
      if (s.state !== state) return;              // すでに割り込まれている
      if (s.ending) {
        this.sessions.delete(s.id);
        this.status.delete(s.id);
      } else {
        const next = (def && def.next) || 'idle';
        s.state = next;
        s.prevState = state;
        s.stateSince = Date.now();
      }
      this._emit();
    }, ms);
    if (t.unref) t.unref();
    this._timers.set(s.id, t);
  }

  _collect() {
    const now = Date.now();
    let dirty = false;
    for (const [id, s] of this.sessions) {
      if (now - s.updatedAt > this.staleMs) {
        this._clearTimer(id);
        this.sessions.delete(id);
        this.status.delete(id);
        dirty = true;
      }
    }
    if (dirty) this._emit();
  }

  handleEvent(ev) {
    const name = ev && (ev.hook_event_name || ev.hookEventName || ev.event);
    if (!name) return;
    const id = ev.session_id || ev.sessionId || 'unknown';
    const s = this._session(id);
    s.updatedAt = Date.now();
    if (ev.cwd) s.cwd = ev.cwd;

    this.log.unshift({
      at: Date.now(), session: id.slice(0, 8), event: name,
      tool: ev.tool_name || '', note: ev.message || ev.reason || '',
    });
    if (this.log.length > 200) this.log.length = 200;

    switch (name) {
      case 'SessionStart':
        s.ending = false;
        s.turnStartedAt = null;
        s.tool = null;
        this._oneShot(s, 'wake');
        break;

      case 'SessionEnd':
        s.ending = true;
        s.tool = null;
        s.turnStartedAt = null;
        this._oneShot(s, 'sleep');
        break;

      case 'UserPromptSubmit':
        s.turnStartedAt = Date.now();
        s.tool = null;
        s.trail = [];                       // ターンが変わったら履歴も切り替える
        s.prompt = shortPrompt(ev.prompt);  // 「今なにを頼まれているか」がバーの主役
        this._set(s, 'thinking');
        break;

      case 'PreToolUse':
        s.tool = { name: displayTool(ev.tool_name), brief: briefOf(ev.tool_name, ev.tool_input) };
        this._trailPush(s, ev.tool_name, s.tool.brief);
        if (!s.turnStartedAt) s.turnStartedAt = Date.now();
        this._set(s, 'working');
        break;

      case 'PostToolUse':
      case 'PostToolBatch':
        this._trailMark(s, ev.tool_name, 'ok');
        s.tool = null;
        this._set(s, 'thinking');
        break;

      case 'PostToolUseFailure':
        s.tool = { name: displayTool(ev.tool_name), brief: briefOf(ev.tool_name, ev.tool_input) };
        this._trailMark(s, ev.tool_name, 'fail');
        this._set(s, 'error');
        break;

      case 'PermissionRequest':
        s.tool = { name: displayTool(ev.tool_name), brief: briefOf(ev.tool_name, ev.tool_input) };
        if (!s.turnStartedAt) s.turnStartedAt = Date.now();
        this._set(s, 'approval');
        break;

      case 'PermissionDenied':
        // 却下されたら承認待ちは解ける。直前の状態へ戻す
        this._set(s, s.prevState === 'approval' ? 'thinking' : (s.prevState || 'thinking'));
        break;

      case 'Notification':
        if (looksLikeNeedsInput(ev)) {
          if (ev.tool_name) s.tool = { name: displayTool(ev.tool_name), brief: briefOf(ev.tool_name, ev.tool_input) };
          this._set(s, 'approval');
        }
        break;

      case 'Stop':
        s.turnStartedAt = null;
        s.tool = null;
        this._oneShot(s, 'done');
        break;

      case 'StopFailure':
        s.turnStartedAt = null;
        this._set(s, 'error');
        break;

      default:
        // 未知イベントでも「生きている」証拠にはなるので updatedAt だけ更新済み
        return;
    }
    this._emit();
  }

  // statusLine から来る数値。イベントではないので状態は変えない
  handleStatus(payload) {
    const id = (payload && (payload.session_id || payload.sessionId)) || 'unknown';
    const cw = payload.context_window || {};
    const rl = payload.rate_limits || {};
    const co = payload.cost || {};
    const ws = payload.workspace || {};
    const repo = ws.repo || {};
    const pr = payload.pr || {};
    const wt = payload.worktree || {};
    this.status.set(id, {
      at: Date.now(),
      // コンテキスト
      contextPct: num(cw.used_percentage),
      inputTokens: num(cw.total_input_tokens),
      outputTokens: num(cw.total_output_tokens),
      contextSize: num(cw.context_window_size),
      // セッション
      sessionName: payload.session_name || null,
      model: payload.model && (payload.model.display_name || payload.model.id),
      version: payload.version || null,
      // 作業量
      costUsd: num(co.total_cost_usd),
      durationMs: num(co.total_duration_ms),
      apiDurationMs: num(co.total_api_duration_ms),
      linesAdded: num(co.total_lines_added),
      linesRemoved: num(co.total_lines_removed),
      // 枠。resets_at は epoch 秒であって ISO 文字列ではない
      fiveHourPct: rl.five_hour && num(rl.five_hour.used_percentage),
      fiveHourResetsAt: rl.five_hour && num(rl.five_hour.resets_at),
      sevenDayPct: rl.seven_day && num(rl.seven_day.used_percentage),
      sevenDayResetsAt: rl.seven_day && num(rl.seven_day.resets_at),
      // セッションの設定
      effort: (payload.effort && payload.effort.level) || null,
      fastMode: payload.fast_mode === true,
      thinking: !!(payload.thinking && payload.thinking.enabled),
      outputStyle: (payload.output_style && payload.output_style.name) || null,
      agent: (payload.agent && payload.agent.name) || null,
      // 置き場所
      cwd: ws.current_dir || payload.cwd || null,
      repo: repo.name ? [repo.owner, repo.name].filter(Boolean).join('/') : null,
      branch: wt.branch || ws.git_worktree || null,
      worktree: wt.name || null,
      pr: pr.number ? { number: pr.number, state: pr.review_state || null, kind: pr.kind || 'pr' } : null,
    });
    // statusLine が届いている = そのセッションは生きている。
    // オーバーレイをセッションの途中で起動すると SessionStart を取り逃していて
    // バーが空のままになるので、ここで idle として起こす。
    // 実際の状態は次のフックイベントが上書きする。
    const s = this._session(id);
    s.updatedAt = Date.now();
    this._emit();
  }

  // 表示用に畳み込む。
  // only を渡すと、その接頭辞に一致するセッションだけを対象にする。
  // 実セッションが動いている最中でもテストが自分の分だけを見られるように。
  snapshot(only) {
    const now = Date.now();
    const src = [...this.sessions.values()]
      .filter((s) => !only || String(s.id).startsWith(only));
    const list = src.map((s) => {
      const st = this.status.get(s.id) || {};
      return {
        // statusLine 由来をまとめて載せる。フック由来のほうが新しいので後で上書きする
        ...st,
        id: s.id,
        short: s.id.slice(0, 8),
        state: s.state,
        label: LABEL[s.state] || s.state,
        tool: s.tool,
        trail: s.trail,
        prompt: s.prompt,
        toolCount: s.trail.length,
        failCount: s.trail.filter((t) => t.status === 'fail').length,
        cwd: s.cwd || st.cwd || null,
        dir: baseName(s.cwd || st.cwd),
        turnStartedAt: s.turnStartedAt,
        stateSince: s.stateSince,
        priority: PRIORITY[s.state] ?? 0,
      };
    });

    // 優先度 → 同点なら更新が新しいほう
    list.sort((a, b) => (b.priority - a.priority) || (b.stateSince - a.stateSince));

    // 手動で固定していればそれを先頭にする。
    // ただし承認待ちのセッションがあるときは固定より優先する ——
    // 承認待ちを見逃さないことがこのアプリの目的なので、そこは譲らない。
    const pinnedIdx = this.pinned ? list.findIndex((x) => x.id === this.pinned) : -1;
    const overridden = pinnedIdx > 0 && list[0].state === 'approval';
    if (pinnedIdx > 0 && !overridden) list.unshift(list.splice(pinnedIdx, 1)[0]);

    const lead = list[0] || null;
    const state = lead ? lead.state : 'asleep';

    return {
      at: now,
      state,
      label: LABEL[state],
      accent: (STATES.states[state] || {}).accent || '#6FD3D9',
      lead,
      sessions: list,
      sessionCount: list.length,
      attention: state === 'approval',
      pinned: this.pinned && list.some((x) => x.id === this.pinned) ? this.pinned : null,
      pinOverridden: overridden,      // 固定中だが承認待ちに割り込まれている
    };
  }

  _emit() {
    const snap = this.snapshot();
    const key = JSON.stringify(snap, skipVolatile);
    if (key === this._snapshot) return;
    this._snapshot = key;
    this.emit('change', snap);
  }
}

// 経過時間だけで差分と判定されると毎秒 emit してしまうので除外する
function skipVolatile(k, v) {
  return k === 'at' ? undefined : v;
}

function num(v) {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

function baseName(p) {
  if (!p) return null;
  const parts = String(p).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
}

module.exports = { Machine, STATES, PRIORITY, LABEL, briefOf, displayTool };
