# claude-code-overlay

**裏で動いている [Claude Code](https://code.claude.com) が今なにをしているかを、
画面上端の常時表示バーで見せる。**

ターミナルを見ていないと、承認待ちで止まっていることに気づけない。
マスコットの色とテンポが状態を表すので、視界の端でも分かる。

![9状態のバー](docs/bar.png)

Windows 用の Electron アプリ。表示専用で、承認ボタンなどの操作はしない。

- **9状態**をマスコットで表示。承認待ちだけ色・動き・効果音が変わる
- 今動いているツール、そのターンの**依頼内容**、**ツール履歴**（失敗は赤で残る）
- コンテキスト使用率、5時間枠、コスト、差分行数、PR、モデル
- 複数セッションを並べて表示。**クリックで切り替え**
- **効果音**。承認待ちを音でも知らせる（Web Audio 合成、音源ファイル無し）

## 仕組み

```
[Claude Code]
   │ hooks (type:"http")  → POST 127.0.0.1:7777/e
   │ statusLine (command) → POST 127.0.0.1:7777/s
   ▼
[ローカルHTTPサーバ + 状態機械]   ← Electron と同一プロセス
   ▼
[透過オーバーレイ]  http://127.0.0.1:7777/ui/
```

サーバをアプリと同じプロセスに置いたので、常駐サービスもプロセス間通信も要らない。
フックは `type: "http"` なので、ツール呼び出しのたびにプロセスが起動することもない。

サーバがレンダラも配信しているので、バーの中身は普通のブラウザでも同じ URL で開ける。
透過ウィンドウでは DevTools が使えないため、見た目の調整はブラウザ側で詰める。

## 必要なもの

- Windows 10 / 11
- Node.js 20 以上
- Claude Code（フックと statusLine を使う）

---

## 使う

サーバはアプリの中に同居しているので、**起動するものは1つだけ**。別途サーバを立てる必要はない。

```bash
git clone https://github.com/rata-a2/claude-code-overlay.git
cd claude-code-overlay
npm install
node scripts/shortcut.js --apply
```

`cc-overlay.lnk` ができるので、ダブルクリックで起動する。以後はこれだけ。
`electron.exe` を直接叩くショートカットなので、コンソールが一切出ない。
デスクトップに置きたいなら `--desktop` を足す。

ログオン時に自動で上げるなら:

```bash
node scripts/shortcut.js --startup --apply
```

やめるときは `--startup --uninstall --apply`。スタートアップフォルダに .lnk を置くだけで、
レジストリは触らない。

開発中にログを見たいときは `npm start`（ターミナルを1枚占有する）。

トレイに常駐する。バーは既定でプライマリモニタの上端。`Ctrl+Alt+O` で表示/非表示。
終了はトレイメニューから。

> アプリを終了したまま放置すると、Claude Code が毎ツール呼び出しで
> `127.0.0.1:7777` を叩き続けて接続エラーの通知が出る。しばらく使わないなら
> `node hooks/install-hooks.js --uninstall --apply` でフックも外しておく。

次に Claude Code 側の設定を入れる。**まず dry-run で差分を見る**:

```bash
node hooks/install-hooks.js
```

問題なければ適用する（`~/.claude/settings.json` のバックアップを取ってから書く）:

```bash
node hooks/install-hooks.js --apply
```

既存のフックと既存の `statusLine` は消さない。`statusLine` がすでにある場合は
触らずに警告だけ出す。戻すときは:

```bash
node hooks/install-hooks.js --uninstall --apply
```

反映されるのは**次に起動する Claude Code セッションから**。

---

## バーに出るもの

左＝今の動き / 中央＝依頼と履歴 / 右＝数値、の3群。

```
🐣 承認待ち │ Write settings.json │ バーの要素追加 you/cc-overlay@main
   │ 「要素を追加したいです」 ····· Read Grep Edit Bash │ ● xlog
   │ #42  +412 −96  ctx ▬▬▬ 63%  5h ▬ 41% ↺2h05  $1.27  1:24  HIGH FAST  Opus 5
```

| 要素 | 出どころ | 意味 |
|---|---|---|
| マスコット + 状態名 | フック | 9状態。背後の暈しがアクセント色 |
| ツール chip | `PreToolUse` | 今動いているツールと引数の要約 |
| セッション名 | `session_name` | `/rename` や自動命名の名前 |
| repo@branch | `workspace.repo` / `worktree.branch` | 置き場所 |
| **依頼** | `UserPromptSubmit` | そのターンで頼んだこと。余白はここが伸びて埋める |
| **ツール履歴** | `Pre/PostToolUse` | このターンで呼んだ順。失敗は赤で残る。幅がある分だけ古いものまで見える |
| 他セッション | フック | 承認待ち/エラーのセッションは色付きで目立つ |
| PR | `pr.number` / `review_state` | レビュー状態で枠色が変わる |
| 増減行数 | `cost.total_lines_*` | このセッションで変えた量 |
| ctx ゲージ | `context_window.used_percentage` | 75%で橙、90%で赤 |
| 5h ゲージ | `rate_limits.five_hour` | 枠の消費と、戻るまでの時間 |
| コスト | `cost.total_cost_usd` | |
| 経過 | フック | ターン開始からの時間 |
| バッジ | `effort` / `fast_mode` / `output_style` / `agent` | 既定と違うものだけ出る |
| モデル | `model.display_name` | |

幅が足りなくなったら右の弱いものから消える（バッジ → コスト/PR → 5h/差分 →
履歴 → セッション名 → 依頼/モデル → 他セッション）。判定は viewport ではなく
バー自身の幅（`@container`）なので、モニタを変えても並べて確認しても同じに動く。

**依頼の表示はトレイメニューの「依頼内容を出す」で切れる**（画面共有のとき用）。

## 状態

| 状態 | 種類 | トリガー | 次 | アクセント |
|---|---|---|---|---|
| `asleep` | ループ | セッション無し | — | `#4E5F86` |
| `sleep` | 一発 1.25s | `SessionEnd` | `asleep` | `#63769E` |
| `wake` | 一発 1.17s | `SessionStart` | `idle` | `#6FD3D9` |
| `idle` | ループ | `Stop` 後 | — | `#6FD3D9` |
| `thinking` | ループ | `UserPromptSubmit` / `PostToolUse` | — | `#9B8CF0` |
| `working` | ループ | `PreToolUse` | — | `#F5B94F` |
| `approval` | ループ | `PermissionRequest` / `Notification` | — | `#F4614A` |
| `done` | 一発 0.75s | `Stop` | `idle` | `#4FC96A` |
| `error` | ループ | `PostToolUseFailure` / `StopFailure` | — | `#9C6B70` |

同時に条件が立ったときは `approval` > `error` > `working` > `thinking` > `idle` > `asleep`。
一発アニメは再生中に上位イベントが来たら中断して切り替わる。承認待ちを 0.75 秒
待たせる意味はない。

複数セッションはマスコット1体 + 残りを右側のチップで表示。

## 表示するセッションを切り替える

既定は「優先度がいちばん高いセッション」。手動で固定もできる。

- **右側のセッションチップをクリック** — そのセッションに切り替わる
- **マスコットかセッション名をクリック** — 自動（優先度順）に戻す
- トレイメニューの **表示するセッション** からも選べる

固定中は 📌 が出る。

**承認待ちは固定に割り込む。** 固定したセッションを見ている最中に別のセッションが
承認待ちになったら、そちらへ一時的に切り替わって 📌→ に変わる。承認が解けたら
固定していたセッションに戻る。承認待ちを見逃さないことがこのアプリの目的なので、
そこだけは固定より優先させている。

## 効果音

音源ファイルは持たず、Web Audio で合成している（`src/renderer/sound.js`）。
配布物が増えないし、音色・長さ・音量を数値で直せる。

| 合図 | 既定 | 音 |
|---|---|---|
| `approval` | ✅ | D major を駆け上がる3音。いちばん目立つ |
| `done` | ✅ | 4度上がって終わる2音 |
| `error` | ✅ | 低く下行する2音。うるさくしない |
| `wake` | — | 単発の軽い合図 |
| `sleep` | — | 静かに下りる3音 |

どれも 0.5 秒以内。**どのセッションの遷移でも鳴る**（承認待ちを取りこぼさないため、
バーに映っていないセッションでも鳴る）。同じ音は 1.2 秒以内に連打されない。

トレイメニューの **効果音** で個別にオン/オフと音量を変えられる。
`/sound` を開くと試聴と波形の確認ができる。

音が鳴らないときは `/health` の `renderer.audio` を見る。`running` なら出せる状態。
`suspended` だと Chromium が止めている（オーバーレイはクリックされないので、
`main.js` で `autoplay-policy` を解除してある）。

### 設計上の判断

- **`Notification` に matcher を付けていない。** 通知種別の文字列に依存すると、
  表記が変わったときに承認待ちの保険が黙って消える。全部受け取って
  `src/machine.js` の `looksLikeNeedsInput()` で絞っている。
- **`PermissionDenied` を追加。** 却下されたときに承認待ちから確実に戻れる。
- **フックに `timeout: 5` を付けた。** 既定は 600 秒なので、サーバが応答しない
  ときに待たされる。
- **マスコットの背後にアクセント色の暈しを敷いた。** 実寸 32px だとアンテナ先端の
  色が数ピクセルしかなく、状態の手掛かりとして機能しなかったため。
- **statusLine の受信でもセッションを起こす。** セッションが動いている最中に
  オーバーレイを起動すると `SessionStart` を取り逃していてバーが空のままになる。
  statusLine が届いている = 生きている、なので `idle` として起こし、次のフック
  イベントに上書きさせる。

---

## 設定

`~/.cc-overlay/config.json`。トレイメニューの **濃さ / 高さ / 位置 / モニタ** からも変えられ、
変更は再起動なしでバーに反映される（`/config` を SSE で撒き直している）。

| キー | 既定 | 意味 |
|---|---|---|
| `port` | `7777` | 変えたらフックも入れ直す（`--port`） |
| `barHeight` | `38` | バーの高さ px |
| `slabAlpha` | `0.90` | 下地の濃さ。0 で完全透明、1 で不透明 |
| `idleOpacity` | `0.86` | 待機・休止のときの全体の濃さ |
| `activeOpacity` | `1.0` | それ以外のときの全体の濃さ |
| `position` | `"top"` | `"top"` / `"bottom"` |
| `reserveRight` | `150` | 右端を空ける幅 px。ウィンドウのボタンを避ける。`bottom` では効かない |
| `displayIndex` | `-1` | `-1` でプライマリ |
| `showWhenAsleep` | `true` | セッションが無いときバーを出すか |
| `showPrompt` | `true` | 依頼内容をバーに出すか。画面共有のときは切る |
| `sound.enabled` | `true` | 効果音を鳴らすか |
| `sound.volume` | `0.35` | 音量 0〜1 |
| `sound.cues.*` | 下表 | 合図ごとのオン/オフ |
| `staleSessionMs` | `2700000` | これだけ無音なら死んだセッションとみなす |

---

## 開発

```bash
npm run headless           # Electron 抜きでサーバだけ。イベントがコンソールに出る
node scripts/simulate.js check   # 状態遷移のアサート（52項目）
node scripts/simulate.js demo    # 一周ゆっくり流して目で見る
```

テストは `sim-` で始まるセッションだけを作り、`/state?only=sim-` で自分の分だけを見る。
本物の Claude Code が同じサーバに繋がっている最中に回しても、互いに影響しない。

| URL | 中身 |
|---|---|
| `/ui/` | バー本体 |
| `/debug` | イベントログ + 状態を手で送るボタン + シナリオ再生 |
| `/states` | 9状態を実寸で並べる。32px で読めるかの確認用 |
| `/sound` | 効果音の試聴と波形。音量を変えながら聴ける |
| `/state` | 現在のスナップショット JSON（`?only=<接頭辞>` で絞れる） |
| `/log` | 直近イベント JSON |
| `/cue` | `{"kind":"approval"}` を POST すると全バーで鳴る |
| `/pin` | `{"session_id":"..."}` を POST で表示を固定。`null` で解除 |

アセットは `assets/mascot/`（VP9 アルファ付き WebM、9状態で 348KB）。
`mascot.blend`（このリポジトリには含まない）の `M_<state>` シーンから焼き直せる。

---

## つまずくところ

- **オーバーレイを起動していると、他の Electron アプリ（Claude デスクトップなど）が起動しなくなる**
  `enable-transparent-visuals` スイッチが原因だった。これは Linux(X11) 向けの回避策で
  Windows では不要なうえ、Chromium の GPU / コンポジタ初期化に影響する。
  同じ GPU ドライバを共有する他の Chromium 系アプリが、ウィンドウを出せないまま
  終了することがあった（クラッシュログは残らず「なにも起きない」ように見える）。
  今は `process.platform === 'linux'` のときだけ付けている。

- **バーが真っ黒になる / 出ない**
  透過ウィンドウは GPU 構成の影響を受ける。`npm run headless` してブラウザで
  `http://127.0.0.1:7777/ui/` を開き、そこでは正しく出るか確かめると切り分けられる。

- **他のアプリを触るとマスコットが 1fps になる**
  `backgroundThrottling: false` が効いていない。`src/main.js` を確認。

- **`ポート 7777 が使用中`**
  すでに起動しているか、`npm run headless` が残っている。

- **アプリ未起動時にトランスクリプトへ接続エラーが出る**
  http フックは同期なので接続失敗が通知される。うるさければコマンドフックに切り替える:
  ```bash
  node hooks/install-hooks.js --command --apply
  ```
  `async: true` で走るので Claude Code を待たせない。代わりにツール呼び出しごとに
  Node の起動コストがかかる。

- **statusLine を書き換えたくない**
  ```bash
  node hooks/install-hooks.js --no-statusline --apply
  ```
  コンテキスト% とモデル名は出なくなる。フックだけでは取れない値なので。

- **ウィンドウの最小化/最大化/閉じるボタンが押しにくい**
  画面上端に置くと最大化ウィンドウのキャプションボタンに被る。既定で右端を
  **150px 空けて**あるので普通は当たらないが、拡張ボタンを持つアプリだと足りない
  ことがある。トレイの **右端を空ける** で 220 / 320px に広げられる。

  クリック透過にしているだけでは解決しない。ボタンが見えなくなるし、ホバーの
  反応も出ないので、ウィンドウ自体を縮めて物理的に避けている。
  `/health` の `window.reservedRight` で実際に空いている幅を確認できる。

- **最大化したウィンドウの上端が隠れる**
  バーの高さぶんだけ内容が隠れるのは既知。`SHAppBarMessage` で領域を予約するには
  ネイティブ呼び出しが要る（未実装）。当面は `position: "bottom"` にするか
  `Ctrl+Alt+O` で退避する。

---

## この先

当初の目的（承認待ちを見逃さない）は達成できている。残っているのはこのあたり。

- **複数セッションを行に展開する** — 今はチップ1行。3つ以上を常用するなら足りない
- **設定画面** — 今はトレイメニューと JSON 直編集
- **`SHAppBarMessage`** — 画面上端の領域を予約して、最大化ウィンドウと重ならないようにする
- **配布形式** — 今は clone して npm install

---

## ライセンス

MIT。`LICENSE` を参照。

マスコットの WebM は Blender で手続き的に生成したもので、同じく MIT の範囲で扱う。
