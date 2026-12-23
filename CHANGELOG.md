# 変更履歴

製品の版は `--version`、他のツールとやり取りできる形式は `capabilities` で確認します。
出力契約には製品版とは別に `/v1` などの形式番号を付けます。新しい項目や形式が増えても、
必要な形式の提供が続いている間は、対応する機能を利用できます。

## 0.138.0

- 自チーム・対戦相手レポートの「ホーム」から、練習テーマごとに根拠映像を再生できます。注釈や確認済みのシュートで止まり、練習内容や成功条件を横に表示します。判定保留のシュートにはマークを付けません。
- 練習項目から根拠映像を2本並べ、注釈やシュートの時刻を揃えられます。映像、攻守連動の図、3D、Tactical Lab で注目するスペースの番号を揃えました。
- Tactical Lab で選手を動かすと、面積比の変化と初期配置との差を確認できます。「変更案を3Dで見る」で初期配置と交互に表示できます。
- 注釈時点の写真を取得できた練習に、A4印刷用の図解シートを追加しました。選手の写真を含むため、共有先を確認してください。文字のみの練習シートも引き続き使えます。
- シュート一覧では判定時刻を確認できたキックの写真を表示します。ZIPを展開したレポートでは、ホームの「レポートを印刷」で紙面用の配置に切り替え、PDFに保存できます。
- 過去の試合には「保存データで新版を作成」を使えます。独自テンプレートの更新方法は[映像レポートの利用ガイド](docs/analysis-inputs.md#独自テンプレートを移行する)にあります。
- ADEで専用作業ツリーを削除する前に、Git が無視するフォルダも含め、内部に別のリポジトリがある場合は削除を中止します。

## 0.137.0

- Vertex AI の自チーム・対戦相手レポートに、試合の要点とスタッツ比較、根拠映像へのリンク、注目シーンをまとめたホームを追加しました。確認できたシュートとPK戦のキックを分け、GKセーブは守備側に数えます。
- 自チームのポジション図と早見表から、根拠映像や練習案を確認できます。攻守連動を絞り込み、注釈を使った配置図と映像を並べられます。
- 「動画編集」では図形とコメントを時刻に合わせて記録し、指示をJSONに保存できます。2画面比較もこのタブから開けます。映像入りのPNGはADE内の表示から保存してください。
- 「3D・Lab」で選手の肩越し視点、360度の周回と注釈の表示切り替えを追加しました。重複した記録や未確認の場面を3Dの生成対象から外しました。Tactical Lab では場面のサムネイルからボードを切り替えられます。
- 更新したレポートは「保存データで新版を作成」で確認できます。独自レイアウトを使う場合は [テンプレートの移行手順](docs/analysis-inputs.md#独自テンプレートを移行する) を確認してください。
- 戦術ボードや描画中の操作が別の指に移る問題を修正しました。空間ビューの読み込みが完了しない場合は、同じ場面を再読み込みできます。
- ADE がリベース中やブランチの変わった作業ツリーを削除済みと扱わないようにしました。

## 0.136.0

- Vertex AI のレポートを Analysis Viewer の表示に合わせて更新しました。自チーム・対戦相手のホームに主要な数値、根拠映像に結び付く所見、次の練習をまとめました。選手・コーチのホームにも映像へのリンクを追加しました。
- 「映像一覧」で2本を並べ、再生速度を変えて見比べられます。スマートフォンでは映像を縦に並べ、説明をその下に表示します。
- 3Dで元映像と練習用の仮配置を併記し、注釈の時刻に移動できます。Tactical Lab では各選手に最も近い領域の面積比を配置ごとに再計算します。
- 新しい3DとLabのテンプレートを分析計画の照合対象に含めました。保存済みの結果は「保存データで新版を作成」で再生成できます。独自テンプレートの更新手順は [分析入力と成果物](docs/analysis-inputs.md#独自テンプレートを移行する) に記載しています。
- ADE の検索やコマンド選択で、日本語入力の確定に使ったキーが画面の操作にも反映される問題を修正しました。

## 0.135.0

- Vertex AI の自チーム・対戦相手レポートで、最優先の課題から根拠映像、注釈、3D、Tactical Lab、練習案に移動できます。成功条件と記録欄の付いたA4用練習シートも保存できます。
- 抽出映像の開始時刻と参照先を照合します。試合中、PK戦、プレー外、判定保留を区別し、再開前の場面は補足に回します。試合全体のスコアや位置が不明なシュートの座標は補いません。個人評価では本人の関与を確認します。
- 対戦相手の映像を最大3本扱い、`--max-clips` の枠を各映像に配分します。映像の監査と文章生成を分ける方式では、観察結果を文章生成で書き換えません。注釈の生成に失敗してもレポート本体を作成します。
- ADE から閲覧用の映像付きZIPを保存できます。照合済みのレポートから、Vertex AIに再送せず別の新版を作成できます。CLIでは `--rerender-from` を使います。台帳のHTMLは引き続き本文だけを表示します。
- Vertex AI 用の独自レイアウトは `templates/vertex_team_report.html` に移行してください。詳しくは [分析入力と成果物](docs/analysis-inputs.md#vertex-ai-の映像レポート) を参照してください。

## 0.134.0

- **Vertex AI 単独実行での 3D空間ビューア ＆ Tactical Lab 自動生成 + アーティファクト UI 刷新**:
  - `runtime/vertex-review/scripts/generate_tactical_3d.py`（新規）: Vertex AI のクリップ監査・スペース注釈（`initial_annotations.json`）から、外部依存・Blender 不要の自己完結型インタラクティブ **3D空間ビューア**（`blender_3d/reconstruction/viewer/index.html`：回転・拡大・視点プリセット・空間楕円・アニメーション矢印・サムネイル連携）、**Tactical Lab**（`tactical_lab/full.html`：ドラッグ配置・Voronoi 支配率・12×8 xT グリッド・配置 JSON 保存）、`scenes.json`、`comparison.jpg` を自動生成（推定座標であることを明示し、`--base-bundle` 指定時は校正済み Blender バンドルを優先）。
  - `runtime/vertex-review/scripts/vertex_review.py` / `render_vertex_report.py`: `--base-bundle` 未指定時も自動で 3D / Tactical Lab を生成してレポートの `3D空間・Tactical Lab` タブおよび `iframe` へ反映。
  - `src/ade/analysis.mjs` / `src/ade/host.mjs` / `src/ade/server.mjs`: 3D / Lab 検出・先頭 6 枚サムネイル一覧・主要ファイル合計サイズを追加し、`/report-artifact/` 404 時の不要な `frame-ancestors 'none'` 応答を解消。
  - `src/ade/ui/panels.mjs` / `src/ade/ui/enhancements.css`: レポートの **「パネルを広げる / 通常幅に戻す」**（`.wide-panel`）トグル、サブナビの **`3D` / `Lab`** 直リンク、**KPI ストリップ・クイック起動カード・サムネイルストリップ・種別バッジ付きファイル一覧・3 ステップ GCS（dev）カード** を実装。

## 0.133.1

- **HTML レポート iframe の Cookie 送信修正**:
  - `src/ade/ui/app.mjs`: `api()` で `reportArtifact` 呼び出し時に `credentials: 'same-origin'` を指定し、`HttpOnly` の `adeReport` Cookie がブラウザに保存されず iframe が `403`（`frame-ancestors 'none'`）で拒否されていた不具合を修正。

## 0.133.0

- **HTML/CSS レポートプレビュー・アーティファクトダウンロード・GCS（dev）反映ブリッジ**:
  - `src/ade/server.mjs` / `src/ade/host.mjs` / `src/ade/analysis.mjs`: 照合済みレポート配下（`index.html`・`report_data.json`・`initial_annotations.json`・`vertex_audit.json`・`evidence.json`・`clips/*.mp4`・`thumbs/*.jpg`）を `HttpOnly; SameSite=Strict` HMAC Cookie 付きの `/report-artifact/<handle>/<relPath>` で安全に配信（`Range` 206 ストリーミング・`?download=1` 添付ダウンロード・パストラバーサル/symlink 遮断・レポート専用 CSP）。本体 ADE の CSP は `frame-src 'self'` 追加のみで厳格維持。
  - `src/ade/ui/panels.mjs` / `src/ade/ui/timeline.mjs` / `src/ade/ui/enhancements.css`: HTML レポートを `readingView` の生テキストではなく専用 `<iframe>` でそのままリッチ表示し、サブナビから「レポート / ソース / 根拠 / 成果物・GCS」「別タブで開く」「HTML をダウンロード」を 1 クリック操作可能に改善。
  - `src/ade/gcs-publish.mjs`: `TACTIXCORE_PUBLISHER_ROOT` / 作業領域内の `package_skill_report.py`・`publish_skill_report.py` を用いた `dev` 専用 2 段階公開（読取専用 `plan` → 確認ダイアログ → `apply`）ブリッジを追加（非公開バケット・プロジェクト・アカウントはリポジトリに一切ハードコードしない）。

## 0.132.0

- **Vertex AI 動画分析完走性の修正**:
  - `runtime/vertex-review/scripts/generate_space_annotations.py`: `max_output_tokens` を `4096` → `16384` に引き上げ（Gemini 4 の思考トークンと出力上限が共有されるため）、`finish_reason` の `MAX_TOKENS` 検知・`LOW` 思考へのフォールバック再試行（最大 2 回）を追加。さらに 1 クリップの注釈生成失敗で試合全体の 10 分分析を異常終了させず、該当クリップを警告付きでスキップ（`skipped_clips` 記録）するよう修正。
  - `src/ade/analysis.mjs`: 失敗メッセージのログパス切り詰め上限を `180` → `420` 文字へ拡大し、`Log: ~/.../engine.log` が途中で切れないよう改善。

## 0.131.0

- **最新競合 PR（2026-12-22 夜）反映バッチ**:
  - `src/ade/ui/app.mjs`: `renderTasks()` / `renderLineage()` にシグネチャ差分ガード（`lastTasksSig` / `lastLineageSig`）を追加し、変更のないリフレッシュ時の不要な DOM 再構築を排除（`orca#77241`）。
  - `src/ade/ui/inspector.mjs`: `navigation()` に `lastTabsSig` 差分ガードを追加し、変更のないタブバー再構築を排除（`orca#77241`）。
  - `src/ade/ui/timeline.mjs`: 中断済み（`m.stopped`）・失敗（`m.failed`）のシステム履歴行に明示的な状態バッジ（`中断` / `エラー`）を表示（`t3code#63018`）。

## 0.130.0

- **最新競合 PR（2026-12-22 夕方）反映バッチ**:
  - `src/ade/host.mjs` / `src/ade/ui/panels.mjs`: `allDiffs` に合計バイト上限（`MAX_ALL_DIFFS_BYTES = 2 MiB`）を導入し、上限到達時に差分生成を打ち切って `{ items, truncated, omittedCount }` を返し、UI に省略件数の警告を表示しつつ「すべて反映」の件数を全未承認件数に整合（`t3code#62969`）。
  - `src/ade/ui/app.mjs`: `K` / `P` / `G` / `C` / `F` ショートカットに `e.code` フォールバックを追加し、非ラテン配列でも動作するよう改善（`t3code#62925`）。あわせてタイマー更新 `setInterval` に `!document.hidden` ガードを追加（`orca#77211`）。
  - `src/ade/ui/inspector.mjs`: ウィンドウ `focus` 時の `checkStudio()` を非表示タブ除外・15 秒間隔スロットルに変更し、不要な再確認を削減（`orca#77211`）。
  - `src/ade/ui/source.mjs`: `gutter()` を中間配列・クロージャなしの `for` ループ生成に置換し、`Cmd/Ctrl+S` 保存ショートカットに `e.code === 'KeyS'` フォールバックを追加（`t3code#62925`）。

## 0.129.0

- **最新競合 PR（2026-12-22 午後）反映バッチ**:
  - `src/ade/server.mjs`: SSE `streamEvents()` に `safeWrite()` 失敗時即切断と 30 分上限 `maxLife` タイマーを追加し、サスペンドされたクライアントによるソケット保持を防止（`hermes-agent#174432`）。
  - `src/ade/ui/app.mjs`: `renderStatus()` に `lastStatusSig` 差分ガードを追加し、変更のないフレームでのフッター DOM 再構築を排除（`orca#77086`）。
  - `src/ade/ui/text.mjs`: 単一行チャンクの `diffInlineLines()` で不要な `.split('\n')` を回避（`orca#77036`）。
  - `src/ade/ui/styles.css`: `.choice .icon` / `.thread-item .icon` を `unicode-bidi: isolate` で保護し、RTL 名前の前でも先頭アイコン・接頭辞を安定表示（`t3code#62873`）。

## 0.128.0

- **兄弟展開スイープ（`PATH` サニタイズ統一 & キュー再描画ガード）**:
  - `src/ade/text.mjs`: 共通ヘルパー `safePathEnv()` を追加し、空・相対 `PATH` 要素を排除（`hermes-agent#174259`）。
  - `src/ade/workspace.mjs`・`src/ade/checks.mjs`・`src/ade/terminal.mjs` の全 4 子プロセス起動箇所へ `safePathEnv()` を展開。
  - `src/ade/ui/composer.mjs`: `renderQueue()` に `lastQueueSig` 差分ガードを追加し、変更のないフレームでのキュー DOM 再構築を排除（`hermes-agent#174195`）。

## 0.127.0

- **競合最新 PR 追加改善（描画削減・プラグインキャッシュ・確認ガード）**:
  - `src/ade/ui/app.mjs`: `renderThreads()` と `renderBgWork()` にシグネチャ差分ガードを追加し、変更のないポーリング時のサイドバー全再描画を解消（`hermes-agent#174195`）。非表示タブでの不要な `requestAnimationFrame` をスキップ（`t3code#62652`）。フィルタで 0 件になった際に「フィルタを解除」ボタンを表示（`orca#76655`）。
  - `src/ade/ui/render.mjs`: `ask()` ダイアログに `settled` 単一決済ガード＋送信ボタン `disabled` チェックを追加（`t3code#62613`）。
  - `src/ade/host.mjs`: 直前がすでに圧縮境界（`compact`）のときの重複 `/compact` をスキップ（`t3code#62563`）。
  - `src/video-skills.mjs` & `src/sport-profiles.mjs`: `mtimeMs`/`size`/`ino` で検証される 16 ワークスペース上限キャッシュを追加し、変更時の即時ホットリロードを保ったままバースト時の再読込を排除（`hermes-agent#174101`）。

## 0.126.0

- **競合最新 PR 反映マラソン Batch 2（R126–R150: `t3code` / `orca` / `hermes-agent` / `pi`）**:
  - `src/ade/studio-media.mjs`: HTTP `502` / `504` の明示エラーマップ（`hermes-agent#174206`）、`Buffer.concat` 直後のチャンク解放（`orca#76694`）、`length <= 0` 事前検証および `counted` ガードによる `active` 負値防止（`t3code#62630` / `#62651`）。
  - `src/video-skills.mjs` & `src/sport-profiles.mjs`: パスを含まない単一マニフェスト要約 API（`describeManifest()` / `describeProfile()`、`hermes-agent#174349`）。
  - `src/ade/models.mjs`: `MODEL_IDS` / `isSupportedModelId()` 単一ソース検証（`pi#13372`）。
  - `src/ade/ui/panels.mjs`: マルチスポーツ表記統一（`コート / ピッチで開く`、`試合記録を切り替えますか？`、`orca#76658`）。
  - `src/ade/ui/enhancements.css`: `.combined-diff-scroll` に `scrollbar-gutter: stable`（`pi#13391`）。

## 0.125.0

- **競合最新 PR 反映マラソン Batch 1（R101–R125: `t3code` / `orca` / `hermes-agent` / `pi`）**:
  - `src/ade/text.mjs` & `src/ade/ui/text.mjs`: トルコ語ドット付き `İ`（`t3code#62635`）・分解仮名濁点/半濁点保持（`t3code#62657`）、画像 alt 内脚注除去（`t3code#62667`、`render.mjs` 連携）、動的ルート `[slug]/page.tsx` & 複数拡張子 `script.user.js` のコードフェンス表示（`t3code#62666` / `orca#76734`）。
  - `parseTerminalFileLinks()`: 括弧注釈後のスペース付きパス（`t3code#62696`）、`path(line,col)` 形式（`t3code#62655`）、`ls -F` 記号付き & 拡張子なし既知ファイル `Makefile:10`（`orca#76643`）、パーセントエンコード traversal 拒否（`hermes-agent#174185`）。
  - `src/ade/store.mjs`: `PRAGMA busy_timeout=5000;` と `SQLITE_BUSY`/`SQLITE_LOCKED` 判定（`hermes-agent#174343`）。
  - `src/ade/agents.mjs`: `findExecutable()` で空・相対 `PATH` 要素をスキップ（`hermes-agent#174259`）。
  - `src/ade/server.mjs`: `/api/upload`・`/api/*` で `sec-fetch-site` 同一オリジン検証を強化（`hermes-agent#174175`）。
  - `src/ade/host.mjs`: `/compact` で未実行の承認カード（`m.plan`）を保持（`hermes-agent#174158`）。
  - `src/ade/terminal.mjs`: 1 時間経過した終了済みバックグラウンドジョブの自動期限切れと `clearFinished()`（`hermes-agent#174062`）。
  - `src/ade/ui/render.mjs` / `composer.mjs` / `timeline.mjs` / `styles.css` / `app.mjs`: クリップボード権限拒否メッセージ（`orca#76698`）、音声認識 `onerror` 詳細通知（`t3code#62609`）、圧縮境界 `aria-live="polite"`（`pi#13381`）、`scrollbar-gutter: stable`（`pi#13391`）、`unicode-bidi: plaintext` 展開（`t3code#62568`）、コマンドパレット動画/スポーツ語彙追加（`pi#13384`/`#13398`）。

## 0.124.0

- **Step C: Sport Profile プラグイン化（マルチスポーツのコート／ピッチ図・座標・注釈スキーマ）**:
  - `src/sport-profiles.mjs` を新設し、組み込み 5 プロファイル（`soccer` / `basketball` / `futsal` / `volleyball` / `general`）および `<playground>/.agents/sports/<id>/sport.json`（`tactixcore-sport-profile/v1`）の動的検出（シンボリックリンク・サイズ超過・ID 不一致・組み込み上書き拒否、SVG パス/HEX 色バリデーション）を一元化。
  - `src/ade/match.mjs`・`src/ade/local.mjs`・`src/ade/checks.mjs`・`src/ade/host.mjs` を後方互換を維持したまま `sport` / 複数区分（`Q1..Q4`、`Set 1..3` 等）/ スポーツ別 `outcomes`・`coordMax` に対応。
  - `src/ade/ui/pitch.mjs`・`src/ade/ui/annotate.mjs` を動的 Sport Profile 描画へ対応（スポーツごとのコート線・背景色・注釈キャンバス背景・区分ボタン・指標ラベルを自動切替、CSP 準拠）。
  - `runtime/vertex-review/scripts/render_vertex_report.py`・`vertex_review.py`・`src/analysis.mjs` に `--sport-profile-file` と `_render_sport_court_svg()` を追加し、汎用レポート HTML にスポーツ別コート／フィールド SVG オーバーレイと座標イベントプロットを自動出力。

## 0.123.0

- **Step A + Step B: 単一 `Video Skill Registry` 化 & `.agents/skills/*/skill.json` 動的ディスカバリ＋汎用 HTML レンダラー**:
  - `src/video-skills.mjs` を新設し、組み込み 4 スキル定義および `<playground>/.agents/skills/<id>/skill.json`（シンボリックリンク・サイズ超過・トラバーサル拒否、組み込み上書き防止）の動的検出を一元化。
  - `src/analysis.mjs` / `src/reports.mjs` / `src/ade/local.mjs` / `src/ade/analysis.mjs` / `src/ade/host.mjs` / `src/ade/pi.mjs` / `src/ade/ui/studio-detail.mjs` / `src/interactive.mjs` がすべて `src/video-skills.mjs` を参照するよう統一（スキル追加時の複数箇所修正を撤廃）。
  - `runtime/vertex-review/scripts/vertex_review.py` に `custom` モード（`--skill-id` / `--sport` / `--prompt-file` / `--schema-file` / `--template-file`）と、`render_vertex_report.py` にスポーツ・スキーマ非依存の自己完結 `render_generic_html()` を追加。

## 0.122.1

- **「動画から分析」ボタン押下時の `TypeError`（接続確認トースト誤表示）を修正**: `src/ade/ui/studio-detail.mjs` のモーダル内 `select()` 呼び出しが `render.mjs` の引数シグネチャ `(label, options[{value, text}], value, onchange)` と一致していなかったため開く際に例外が発生していました。全 3 箇所（分析スキル・推論レベル・最大クリップ数）を正しい形式へ修正し、`render.mjs` の `select()` も `onchange` 省略に対応しました。

## 0.122.0

- **全 4 動画分析スキル（自チーム・敵チーム・選手個人・コーチ練習レビュー）を Studio 動画・チャット・検証まで一気通貫で接続**:
  - `src/reports.mjs` の `checkRecord()` が `opponent-scouting-gameplan` + `runner === 'vertex'` のレポート検証を通すように修正。
  - `runtime/vertex-review/scripts/render_vertex_report.py` に自己完結の汎用フォールバック `_render_opponent_fallback_html()` を追加し、`.agents/skills/` 不在でも敵チーム分析レポートを完全表示可能に（公開リポジトリ向けに実チーム名・外部テンプレート非依存）。
  - `src/ade/local.mjs` / `src/ade/analysis.mjs` / `src/ade/pi.mjs` / `src/ade/host.mjs` を拡張し、`own-team-match-review` / `opponent-scouting-gameplan` / `player-individual-analysis` / `coach-training-review` の全 4 スキルを `studioVideoPlan` とチャット自動判定（Pi への生 ID 非送信）でサポート。
  - `src/ade/ui/studio-detail.mjs` の「動画から分析」ボタンを全試合種別で表示し、モーダル内にスキル選択とスキル別入力欄（選手名・識別特徴等）を追加。

## 0.121.0

- **Vertex 動画分析の品質改善（暗転除外・`--max-clips`・`dev` 注釈時刻優先・ユニフォーム色/相手名/推論レベル指定）**:
  - `runtime/vertex-review/scripts/vertex_review.py` に `select_clip_windows()` と `_is_blank_frame()` を追加し、暗転・静止の死に映像を自動スキップしてアクティブ区間からクリップを再配分するように改善。`--max-clips`（4〜40、既定 12）と `--clips-dir` なしの `--clips-spec` にも対応。
  - `src/ade/studio.mjs` がメモリ限定の `videoTargets` に純数値の注釈区間（`{ start_sec, end_sec }` のみ、コメント・生 ID は一切保持／送信せず）を保存し、`src/ade/host.mjs` が実行時に `temp/studio-clips/*.json` として `--clips-spec` 連携。
  - `src/ade/ui/studio-detail.mjs` の **「動画から自チーム分析」** に設定モーダル（自チーム名・自チーム色・相手名・相手色・推論レベル `low/medium/high`・最大クリップ数 `12/18/24`・注釈時刻優先）を追加し、`src/ade/ui/timeline.mjs` の承認カードにも各条件を表示（既定値は `thinkingLevel: 'medium'` / `maxClips: 18`）。

## 0.120.1

- **3D 再構成なしレポート表示時の `TypeError` 修正**: `runtime/own-team-match-review/templates/comprehensive_reference.html` で `REP3D_SCENES` が空配列（Vertex AI 単体実行など）のときに `REP3D_SCENES[0].id` を直接参照してスクリプト全体が停止していた問題を修正。空配列時は安全にスキップして案内を表示します。

## 0.120.0

- **失敗した分析カードからの再試行・`--rerender-from` 途中再開に対応**:
  - `src/analysis.mjs` / `src/ade/analysis.mjs` に `rerenderFrom` / `seededAnnosJson`（作業領域内に限定・シンボリックリンク拒否）と失敗時の `analysisRetry`（`engine/report_data.json` が存在する場合 `canRerender: true`）を追加。
  - `src/ade/host.mjs` に `retryExecute`（`mode: 'rerender' | 'rerun'`）を追加。成功済み計画の再実行は引き続き禁止しつつ、失敗カードのみ明示確認付きで再レンダリング（**Vertex AI 再課金なし**）または再実行（`studio-cache` 動画再利用）が可能になりました。
  - `src/ade/ui/timeline.mjs` の承認カードに、失敗時の **「途中から再レンダリング」** / **「再実行」** ボタンを追加（厳格 CSP・ストレージ規律を維持）。

## 0.119.1

- **Vertex AI 動画分析レポートのバンドル済みテンプレートへのフォールバック修正**:
  - `runtime/vertex-review/scripts/render_vertex_report.py` が `.agents/skills/own-team-match-review/templates/comprehensive_reference.html` が存在しない作業領域（`tactixcore-code` 単体起動等）で `FileNotFoundError` になっていた問題を修正し、同梱の `runtime/own-team-match-review/templates/comprehensive_reference.html` へ自動フォールバックするようにしました（`opponent` も同梱時は同様に参照）。
  - `src/ade/analysis.mjs` が失敗時の stderr の最後の要点行（URL・トークン・ホームパスを伏せ字化、最大 180 文字）をエラーメッセージへ添えるように改善。

## 0.119.0

- **Strategy Navigator `dev` 選択試合から 1 クリック確認付きで自チーム動画分析（Vertex AI）を開始**:
  - `src/ade/studio.mjs` にメモリ限定の不透明ターゲット管理（`consumeWithTargets` / `targetKeyFor` / `describeTarget` / `downloadTarget`）を追加し、既存の `StudioDataManager.ensureVideoFile()` 経由で `dev` 動画を `~/.config/tactixcore-code/studio-cache` へ SHA-256 検証付きダウンロード（再利用・進捗通知対応）。Pi やスレッド保存データには生 Studio ID・URL・`asset_id` を一切渡しません。
  - `src/ade/analysis.mjs` が `studio-cache` 内の検証済みローカル動画ファイルを受け入れ可能に拡張。
  - `src/ade/host.mjs` に `studioVideoPlan` と `STUDIO_VIDEO_REVIEW_RE` による承認カード生成を追加し、`studio-detail.mjs` の **「動画から自チーム分析」** ボタン、および `dev` 連携スレッド内での「自チーム分析…動画からお願いします。」入力の両方から 1 クリック確認カードを生成して実行可能にしました。
  - `src/analysis.mjs` が `TACTIXCORE_VERTEX_PYTHON` および `<profile>/vertex-venv/bin/python` を優先検出するように改善（システム Python を汚さない専用 venv 対応）。
  - 併せて `src/ade/analysis.mjs` が動画レビュー計画でも `spec.game` を保持するように修正（実行時 `STALE_PLAN` 防止）、`src/reports.mjs` の `checkRecord()` に `runner === 'vertex'` の検証を追加（レポート検証時の `INVALID_REPORT` 防止）。

## 0.118.1

- **Studio 動画ストリーミングのエラー理由を分かりやすく表示**:
  - `src/ade/studio-media.mjs` が `503 monthly_cost_quote_expired` / `429 monthly_cost_limit` / `409 monthly_batch_ledger_changed` / `409 monthly_execution_not_funded` / `429 monthly_state_capacity` や `401`・`403`・`429`・`503` を汎用 `STUDIO_MEDIA`（502）へ潰さず、静的な日本語メッセージ付き `AdeError` へ変換するようにしました（エラー本文の読み込みは 4 KiB 上限で、超過時は `chunks.length = 0` で破棄し、上流の任意文字列はそのまま返しません）。
  - `src/ade/studio.mjs` の `stop` 応答と `src/ade/ui/studio-detail.mjs` の `player.onerror` を連携させ、`<video>` 再生失敗時でも実際の理由をステータス欄へ表示できるようにしました。

## 0.118.0

- **動画ファイル（MP4 / MOV / WebM）アップロード UI & Studio 引き継ぎ改善**:
  - `src/ade/server.mjs` に認証・拡張子検証・パストラバーサル除去・2 GiB 上限・中断時クリーンアップ・SHA-256 計算付きのストリーミングアップロード（`POST /api/upload` → `<playground>/uploads/`）を追加。
  - ADE「分析」パネルにドラッグ＆ドロップ対応のアップロード枠（進捗バー付き）を追加し、Veo / YouTube リンク入力と両立。
  - Studio 詳細画面の「分析条件に反映」から `own-team-match-review` / `opponent-scouting-gameplan`（Vertex 認証済みなら `runner: 'vertex'` / `gemini-4-neon` を既定選択）へ引き継ぐようにしました。

## 0.117.1

- **`gemini-helium` の HTTP 400（`Thinking budget is not supported`）を修正**: `@earendil-works/pi-ai` 1.10.0 が `gemini-helium` を `thinkingLevel` 対応モデルとして判定せず `thinkingBudget: 0` を送っていたため、`normalizeVertexPayload()`（`onPayload`）で `thinkingLevel` へ変換するようにしました。あわせて `MODEL_FAILED` のエラー文言で出力上限・タイムアウト・コンテキスト超過を切り分け表示するようにしました。

## 0.117.0

- **チャット対話モード & ADE から Vertex AI 動画分析レポート作成に対応**:
  - `src/analysis.mjs` が `detectVertexAuth()`（ADC `quota_project_id` 優先）を使うように統一。
  - ADE の「分析」パネルに **Vertex AI（動画から直接生成）** エンジン・モデル（`gemini-4-neon` / `gemini-helium` 等）・推論レベル・明示同意チェックを追加し、チャットには確認付き計画カードを生成する `plan_video_review` ツールを追加。
  - CLI 対話モード（`src/interactive.mjs`）に明示確認ダイアログ（`ctx.ui.confirm`）付きの `run_video_review` ツールを追加し、不足 Python パッケージの案内も表示するようにしました。

## 0.116.0

- **最新 Vertex AI チャットモデル 12 種を ADE / CLI `/model` に全公開**: `@earendil-works/pi-ai` 1.10.0 カタログに含まれていた `gemini-4-neon`・`gemini-3.7-flash`・`gemini-3.6-flash`・`gemini-3.5-flash-lite`・`gemini-3.1-flash-lite` と、カタログ未収録の新モデル `gemini-helium`（`EXTRA_VERTEX_MODELS`、料金未検証のため `cost: 0`）を追加しました。

## 0.115.0

- **CLI 対話モード（`tactixcore-code`）の `/model` で Vertex AI モデルを選択可能に**: `src/interactive.mjs` と `src/cli.mjs` が `registerVertexProvider()` で 6 つの Vertex AI モデル（`gemini-4-carbon` / `gemini-4-argon` / `gemini-4-hydrogen` / `gemini-3.8-flash` / `gemini-3.1-pro-preview` / `gemini-3.5-flash`）を Pi の `ModelRuntime` に登録するようにしました。OpenRouter キーなしでも ADC 認証（`quota_project_id` 優先）だけで起動でき、`/model` スラッシュコマンドで切替・`--model` / `--vertex-project` / `--vertex-location` 指定が可能です。

## 0.114.1

- **Vertex AI ADC プロジェクト優先順修正**: `detectVertexAuth()` が `gcloud` の `config_default`（別組織の古いプロジェクトを指す場合がある）より、ADC ファイル自身の `quota_project_id` を優先して解決するようにしました（`--vertex-project` / `GOOGLE_CLOUD_PROJECT` / `GCLOUD_PROJECT` は引き続き最優先）。

## 0.114.0

- **Vertex AI（Google Cloud）認証 & モデル選択対応**: ADE / Pi 1.10.0 ネイティブ `google-vertex` プロバイダー経由で、OpenRouter キーなしでも ADC（`gcloud auth application-default login` + `gcloud config set project`）・サービスアカウント・API キー認証により **Gemini 4 Carbon / Argon / Hydrogen・Gemini 3.8 Flash・Gemini 3.1 Pro Preview・Gemini 3.5 Flash** を選択できるようにしました。モデル選択ダイアログと設定画面で認証状態の表示・再確認ができ、送信先確認ダイアログとフッター案内も OpenRouter / Vertex AI で分離しています。`--vertex-project` / `--vertex-location` オプションも追加しました。

## 0.113.0

- **Batch M（R101〜R108）**: 巨大 diff 表示の凍結/クラッシュを防ぐ `capDiffParts()` と省略バナー（`t3code#60737`）、`/compact` の `compact-boundary` 区切り表示（`pi#13381`）、`⌘K` で `"model"` 検索時にエージェント選択を先頭にしつつ推論レベルもヒットさせる改善と単一パス化（`pi#13398` / `orca#74680`）、`terminal.mjs` `finish()` の二重終了ガード（`orca#74675`）を実装しました。

## 0.112.0

- **第2回 50周改善バッチ（R51〜R100）完了 & ドキュメント・ロックファイル同期**: `docs/ade.md` に `codespell` スペース入りリンク・タブ幅 4 表示を追記し、`package-lock.json` を `0.112.0` に同期しました。

## 0.111.0

- **Batch I（R71〜R80）**: `composer.mjs` の引用ブロック整形を `formatCitationsBlock()` に統合し、`composer` / `app` / `panels` / `local` / `pi` / `sessions` / `workspace-tools` の残存 `.map().join()` 割当を単一パス化しました。

## 0.110.0

- **Batch H（R61〜R70）**: `scripts/ade-enhancements-browser.mjs` を拡張し、Quick Open `path:line`（`L2`）・`⌘/Ctrl+G`（`L3`）・中クリックタブ閉じる・統合/並列差分トグル＆文字単位ハイライト・`⌘K` 差分切替/アーカイブ・`/thinking` 検証を実ブラウザで網羅検証しました。

## 0.109.0

- **Batch G（R51〜R60）**: 端末/チェック出力の `tab-size: 4`（`t3code#60726`）・`/compact` の `ja-JP` バイト表示（`t3code#60723`）・再接続中の送信保留案内（`hermes-agent#173330`）・`activeRun` `#timer` 再利用（`orca#74707`）・非表示タブのフォーカス同期スキップ（`t3code#60716`）・`studio-view`/`studio-mcp` 単一パス化を実装しました。

## 0.108.0

- **50周改善バッチ完了 & ドキュメント・ロックファイル同期**: `docs/ade.md` に `⌘/Ctrl+G` 指定行ジャンプ・ファイルタブ中クリック閉じる・`ja-JP` 数値表記を追記し、`package-lock.json` を `0.108.0` に同期しました。

## 0.107.0

- **Batch C（R21〜R30）**: `clampLineNumber()`、`⌘/Ctrl+G` 指定行ジャンプ（ダイアログ・`⌘K`）、`file-info` の `L<行>` バッジ、`render.mjs` `h()` 単一パス `appendChildren()`、端末履歴ドラフト解除、統合/並列差分スクロール比維持、Batch A〜C 回帰テストを追加しました。

## 0.106.0

- **Batch B（R11〜R20）**: `panels.mjs` / `composer.mjs` / `timeline.mjs` / `annotate.mjs` / `app.mjs` / `pr.mjs` / `match.mjs` / `local.mjs` / `workspace.mjs` の `filter().map()` や O(N×M) 走査を単一パス・`Set` 索引化しました。

## 0.105.0

- **Batch A（R1〜R10）**: ファイルタブ中クリック閉じる（`orca#74697`）・`data-path` 付与とアクティブタブ可視化（`hermes-agent#173320`）・`toLocaleString('ja-JP')` 明示（`t3code#60708`/`#60709`）・`⌘K` アーカイブ/復元（`pi#13394`）・`diffInlineLines` 高速パス・`src/analysis.mjs` 単一パス化を実装しました。

## 0.104.0

- **ドキュメント整合・ロックファイル同期**: `docs/ade.md` に文字単位インライン差分ハイライト・Git 一括ステージ/解除・変更破棄・`/thinking` コマンド・`/git [staged]` を追記し、`package-lock.json` を `0.104.0` に同期しました。

## 0.103.0

- **`/thinking` スラッシュコマンド & `/git` `[staged]` 表示**: 入力欄で `/thinking [auto|off|minimal|low|medium|high]` を補完・即時切替できるようにし、`/git` 出力に `[staged]` ラベルを追加、`/help` に追記しました。

## 0.102.0

- **Git 一括ステージ/解除 & 追跡済み変更破棄**: `workspace.mjs` に `stageAll()` / `unstageAll()` / `discard()`（確認必須・未追跡ファイル拒否）を追加し、変更パネルと Git 差分画面に操作ボタンを追加しました。

## 0.101.0

- **インライン文字単位差分ハイライト**: O(N)・CJK 対応の `diffInlineLines()` を追加し、統合表示・並列表示の両方で対応する削除/追加行の変更箇所を `<mark class="diff-word-add/del">` で強調表示するようにしました。

## 0.100.0

- **ドキュメント整合・ロックファイル同期**: `docs/ade.md` にスペース入り `file:line` リンク・端末履歴（`↑`/`↓`）・Quick Open `path:line` / 同名ファイル区別・スクロール位置維持・差分画面ステージ操作を追記し、`package-lock.json` を `0.100.0` に同期しました。

## 0.99.0

- **スクロール位置維持 & 差分表示切替 `⌘K` コマンド**（`hermes-agent#173339`/`#173360`/`#173352`）: サイドバー開閉やタイムライン更新時に表示中のメッセージをアンカーしてスクロール飛びを防ぎ、`⌘K` から統合/並列差分表示を切り替えられるようにしました。

## 0.98.0

- **端末コマンド履歴（`↑`/`↓`）・差分画面ステージ/解除・キュー拒否通知**（`hermes-agent#173349`）: 端末入力欄で過去の実行コマンドを上下キーで呼び出せるようにし、Git 差分ビュー下部から直接ステージ/解除できるようにしました。キュー内の指示が恒久拒否（`NO_KEY` / `OFFLINE` 等）された場合は黙って捨てず失敗メッセージを記録します。

## 0.97.0

- **スペース入り端末リンク・Quick Open `path:line`・同名ファイル区別・数値ローカライズ**（`t3code#60695`/`#60686`/`#60690`/`#60708`/`#60709`）: 引用/スペース入りワークスペース相対パスの `file:line` リンクに対応し、`⌘P` での行ジャンプ・同名ファイルの親ディレクトリ区別・日本語ロケールでのバイト数 / `tok/s` 表示を追加しました。

## 0.96.0

- **ドキュメント整合・ロックファイル同期**: `docs/ade.md` に `file:line` リンク・`thinkingLevel`・並列差分・SSE `/api/events`・ファイル単位 Git ステージ/解除を追記し、`package-lock.json` を `0.96.0` に同期しました。

## 0.95.0

- **ファイル単位の Git ステージ / ステージ解除**: `workspace.status()` に `staged` / `unstaged` を追加し、`gitStage` / `gitUnstage`（未コミット HEAD での `git rm --cached` 対応・パストラバーサル拒否）、`stagedOnly` コミット、および変更パネルの操作ボタンを実装しました。

## 0.94.0

- **SSE リアルタイムイベントストリーム（`GET /api/events`）**: トークンを URL クエリに含めず `Authorization` ヘッダー付きストリーミング `fetch` でカーソル更新を購読し、非対応・エラー時は `POST /api/watch` に自動フォールバックする仕組みを追加しました。

## 0.93.0

- **統合 / 並列（サイドバイサイド）差分表示トグル**: `buildDiffRows()` で削除+追加チャンクを 2 カラム対応付けし、CSP 準拠クラスベース CSS で並列表示を実装しました。部分承認チェックボックスとインラインレビューコメントを引き続き利用できます。

## 0.92.0

- **Pi 1.10.0 ネイティブ `thinkingLevel` セレクター & `⌘K` コマンド**: `auto` / `off` / `minimal` / `low` / `medium` / `high` を `createAgentSession({ thinkingLevel })` 経由で OpenRouter の `reasoning.effort` に接続しました。入力欄チップ・ダイアログ・日英 `⌘K` パレットから変更できます。

## 0.91.0

- **端末・チェック出力のクリック可能 `file:line` リンク**: 安全なワークスペース相対パス（`src/...:42:5` 等、URL・`..`・機密パス除外）をボタン化し、クリックでファイルビューアの該当行へスクロールするようにしました。

## 0.90.0

- **GitHub Actions CI 追加**: `main` push / PR ごとに Node.js 22.19.0 / 24.12.0 で CSP・Storage 静的検査、`check:public`、`npm test` を自動実行する `.github/workflows/ci.yml` を追加しました。

## 0.89.0

- **懐疑的検証（Deceptive Validation）に伴うドキュメント整合修正**: `docs/ade.md` に `unicode-bidi: plaintext` 混在テキスト表示保護と `./install-tactixcore-code-main.sh` による最新 `main` 一括更新を追記しました。

## 0.88.0

- **第6改善バッチ完了 & グローバル最新 `main` 導入対応**: `tactixcore-code v0.81.0〜v0.88.0`・`soccer-harnessrouter v0.2.7`・`tactixcore-harness v0.1.10` の総合検証（CSP/Storage/Public Tree・Code 全 121 件テスト・Playwright E2E 3 本・Router 全 15 件テスト・3 製品連携 2 本）を完了し、グローバル CLI および全ランチャーを最新 `main` へ更新しました。

## 0.87.0

- **第6改善バッチ回帰テスト追加**: `.truncate` / `.sn-label b` の `unicode-bidi: plaintext` と `analysis-cli.mjs` 単一パス重複オプション拒否の回帰テストを追加しました。

## 0.86.0

- **RTL/混在テキスト表示保護（`unicode-bidi: plaintext`）**（`t3code` #60631 / #60628 / #60625）: チーム名・スレッドタイトル・検索結果の `.truncate` および `.sn-label b` に `unicode-bidi: plaintext` を設定し、混在文字列の語順・記号崩れを防止しました。

## 0.85.0

- **`analysis-cli.mjs` / `analysis.mjs` 単一パス化**: オプション重複検証および許可環境変数抽出の `filter().map()` を直接ループ化しました。

## 0.84.0

- **`pitch.mjs` / `annotate.mjs` / `pi.mjs` 単一パス化**（`orca` #74556）: 累積 xG 軸上限計算・注釈保存ラベル抽出・Pi ストリーム部分テキスト結合で中間配列生成を廃止しました。

## 0.83.0

- **`panels.mjs` 差分チャンク・引用生成の単一パス化**（`orca` #74556）: `changeIndices` 抽出および差分引用の `filter().map()` を直接ループ化しました。

## 0.82.0

- **`app.mjs` ステータス・利用量集計の単一パス化**（`orca` #74556）: `usageDialog()` と `renderStatus()` の多重 `filter`/`map`/`reduce` 走査を 1 パスループへ統合しました。

## 0.81.0

- **`host.mjs` 履歴索引 & `/compact` の単一パス化**（`orca` #74556）: `historyFor()` と `/compact` での中間配列（`filter().map()`）生成を廃止しました。

## 0.80.0

- **第5改善バッチ（3リポジトリ計30周）完了**: `tactixcore-code v0.61.0〜v0.80.0`・`soccer-harnessrouter v0.2.3〜v0.2.6`・`tactixcore-harness v0.1.4〜v0.1.9` の総合検証（CSP/Storage/Public Tree・Code 全 120 件テスト・Playwright E2E 3 本・Router 全 15 件テスト・3 製品連携 2 本）とローカル dev 更新を完了しました。あわせて `source.mjs` の行番号計算で末尾改行ありの選択範囲が 1 行ずれる不具合を `countSplitLines()` で修正し、Quick Open の `close` イベントリスナーで直前ダイアログの遅延 `close` イベントを無視するよう修正しました。

## 0.79.0

- **第5改善バッチ（30周）回帰テスト追加**: `local.mjs` 単一パス集計・`text.mjs` / `ui/text.mjs` O(N) CJK URL 分割・`studio-view.mjs` 単一パス `gameList()` 重複拒否・`terminal.mjs` 事前中断の回帰テストを追加しました。

## 0.78.0

- **`cli.mjs` / `improve.mjs` オプション検証の単一パス化**: `parsed.tokens` の重複・件数検証での中間配列生成を廃止しました。

## 0.77.0

- **Quick Open 閉鎖時のタイマー解除 & スコアリング統合**: ダイアログ閉鎖時に未発火デバウンスタイマーを解除して不要な `mention` 問い合わせを防ぎ、ファジースコアリングの `map().filter()` を単一ループ化しました。

## 0.76.0

- **`source.mjs` ゼロ割当行数カウント & 正規表現ホイスト**: `gutter()` / `selection()` を `countLines()` に置換し、`tokens()` の字句解析正規表現をモジュール定数 `TOKEN_RE` へ引き上げました。

## 0.75.0

- **`parallel-research.mjs` / `interactive.mjs` 完了件数の単一パス集計**: `reports.filter().length` の重複走査を 1 パスループ化しました。

## 0.74.0

- **`studio-view.mjs` 単一パス化**: `unique()` で `map()` 中間配列を作らず早期重複判定し、`gameList()` の `filter().map()` を 1 ループへ統合しました。

## 0.73.0

- **`analysis.mjs` `error`/`close` 二重終了防止**（`orca` #74537）: 子プロセスの `error`・`close` 発火時に `clear()` とログクローズが二重実行されないよう `settled` ガードを追加しました。

## 0.72.0

- **`render.mjs` トーストタイマーの一元管理**: 連続通知時に古い `setTimeout` を即時解除し、不要なクロージャ・タイマー保持を防ぎました。

## 0.71.0

- **`ui/terminal.mjs` 監視タイマー重複防止 & 稼働数ループ化**: 定期チェック開始前に既存 `watchTimer` を明示解除し、稼働プロセス数の集計をループ化しました。

## 0.70.0

- **`workspace.mjs` `browse()` の単一パス化**: `filter().map()` での中間配列生成と二重の `replace(/\/$/, '')` を 1 回のループへ統合しました。

## 0.69.0

- **`text.mjs` / `ui/text.mjs` CJK URL 分割の O(N) 化**: `matchAll()` の昇順性を活かし、`all.indexOf()`（O(N²)）および不要な `.sort()` を 1 パス走査へ置換しました。

## 0.68.0

- **`terminal.mjs` 中断競合・二重終了防止 & 稼働数ループ化**（`orca` #74537）: `abort` リスナー登録直後に `signal?.aborted` を再確認し、`error`/`close` を単一 `settled` ガードで保護しました。稼働中プロセス数も配列コピーなしで集計しています。

## 0.67.0

- **`host.mjs` / `inspector.mjs` 確認待ち件数集計の配列割当削減**: `save()` およびタブバッジ描画時の `changes.filter().length` を単純なループカウンタへ置換しました。

## 0.66.0

- **`app.mjs` タスク完了数集計の配列割当削減**: `renderTasks()` の `tasks.filter().length` を単純なループカウンタへ置換しました。

## 0.65.0

- **`studio.mjs` チーム統計の単一パス化**: `teamsView()` で重複 ID 検出・試合あり件数・登録試合合計を 1 回のループに統合しました。

## 0.64.0

- **`panels.mjs` 単一パス集計化**: `changesPanel()` の逆順化・確認待ち件数集計と、`analysisPanel()` の準備済み経路数集計で不要な中間配列生成を廃止しました。

## 0.63.0

- **`compare.mjs` 不要な配列コピー削減**（`orca` #74524）: 確認待ち件数をループ集計し、メッセージ逆順表示で `slice().reverse()` を廃止しました。

## 0.62.0

- **`annotate.mjs` 注釈集計の単一パス化**: 引用サマリー生成時に `shapes` 配列を 3 回走査（`filter` × 3 + `map`）していた処理を 1 パスループへ統合しました。

## 0.61.0

- **`local.mjs` 単一パス集計 & O(N) 最大 xG 抽出**（`orca` #74524）: `matchAnswer()` で配列コピー付きソートを廃止し、前後半の試行数・xG 集計を 1 パスループ化しました。

## 0.60.0

- **第4改善パッチ回帰テスト & 総合検証完了**: `evaluatePrChecks()` 単一パス集計・`formatCount()` / `formatUsd()` 非有限値ガード・`checkFile()` 事前中断の回帰テストを追加し、全 119 件テスト・Playwright E2E 3 本・3 製品連携検証およびローカル dev 更新を完了しました。

## 0.59.0

- **`panels.mjs` `closeTab()` 確認前タブ削除バグ修正 & `usage.mjs` 非有限値ガード**: 未提案の編集があるタブを閉じる際に、破棄確認をキャンセルしてもタブバーから消えてしまう不具合を修正しました。あわせて `formatCount()` / `formatUsd()` で `NaN`・負数を `—` と表示するよう保護しています。

## 0.58.0

- **`composer.mjs` 未登録モデルフォールバック & `@` 補完キャレット復元**（`hermes-agent` #173319）: 保存済みモデルが利用不可になった際の `controls()` 例外を防ぎ（先頭モデル / ローカルへ安全にフォールバック）、文章途中の `@` 補完確定後にキャレット位置を維持するよう修正しました。

## 0.57.0

- **`checks.mjs` 中断競合・二重終了防止**（`orca` #74537）: `nodeProcess()` で `abort` リスナー登録直後に `signal.aborted` を再確認して子プロセスの取りこぼしを防ぎ、`error`/`close` を単一の `settled` ガードと `cleanup()` に統一しました。

## 0.56.0

- **`server.mjs` 上限超過バッファ解放 & `watch()` 応答ガード**（`orca` #73843）: `body()` で 1 MiB 超過時に `chunks` 配列を即時解放し、`watch()` が非整数 `cursor` または終了済み応答（`writableEnded`）で 20 秒待機しないよう修正しました。

## 0.55.0

- **`timeline.mjs` / `pr.mjs` 単一パス化と不要な配列割当削減**（`orca` #74524）: `timeline()` 描画時に `changes` を `Map` 索引化し、中断メッセージからの直前ユーザー探索をゼロ割当の逆順走査へ置換しました。`evaluatePrChecks()` の状態集計も 1 パスループ化しています。

## 0.54.0

- **`docs/ade.md` 同期（v0.46〜v0.53 反映）**: `--allow-tests` の端末コマンド・バックグラウンドプロセス説明、Studio 絞り込みの `Escape` クリア、`prefers-reduced-motion: reduce` 対応を反映し、全 118 件テスト・Playwright E2E 3 本・3 製品連携検証およびローカル dev 更新を完了しました。

## 0.53.0

- **第3バッチ回帰テスト追加**: `match.mjs` 単一パス集計 / 最大 xG 抽出・`telemetry.mjs` span 500 件上限および 64 KiB 超過応答拒否・`sessions.mjs` 不正 NDJSON スキップおよび 8 MiB 上限保護の単体テストを `ade-enhancements.test.mjs` に追加しました。

## 0.52.0

- **`prefers-reduced-motion: reduce` 対応強化**: 視覚効果の低減設定時に `.cite-flash` アニメーションを無効化し、`jumpToMessage()` のスクロールも `auto`（即時移動）かつ不要な再レイアウトを省略するよう修正しました。

## 0.51.0

- **`diffStatsCache` の真の LRU 退避**: `host.mjs` の `touchDiffCache()` で既存キー更新前に `delete()` を呼び、`Map` の挿入順が最新利用順（LRU）になるよう修正しました。

## 0.50.0

- **Studio 映像照合の `clock()` / `duration` 安全性強化**: `studio-detail.mjs` で非有限値（`NaN`/`undefined`）を `—` と表示し、`duration` 未確定時のシークを保護しました。

## 0.49.0

- **`web.mjs` 上限超過バッファ即時解放 & `sessions.mjs` 単一パス読込**（`orca` #73843）: `fetchPublic()` で 512 KiB 超過時に保持済み `chunks` 配列を即時解放し、`readSessionDiagnostics()` に 8 MiB サイズ確認と単一パス解析を導入しました。

## 0.48.0

- **CLI ヘルプ整合と `Trace` メモリ上限保護**: `ade --help` の `--allow-tests` 説明に端末コマンド・バックグラウンドプロセス実行を明記し、`telemetry.mjs` で保持 span 上限（500 件）および OTLP 応答サイズ上限（64 KiB）を設けました。

## 0.47.0

- **Studio チーム/試合検索の事前正規化 & `Escape` クリア**: `filterList()` で検索対象文字列の正規化をリスト描画時 1 回にキャッシュし、空クエリ時の分割・部分一致走査をスキップしました。検索欄での `Escape` クリアにも対応しています。

## 0.46.0

- **`match.mjs` / `pitch.mjs` の単一パス集計と空ガード**: `metrics()` とピッチ統計を 1 パスループに統一し、最大 xG 抽出の不要な配列コピー・ソート（O(N log N) → O(N)）を廃止しました。`seek()` の空配列ガードも追加しています。

## 0.45.0

- **`docs/ade.md` 同期（v0.37〜v0.44 反映）**: 未解決コンフリクトマーカー拒否・パレット日英キーワード検索・`#split` の `Home` リセットを操作早見表に反映し、3 製品総合検証とローカル dev 更新を完了しました。

## 0.44.0

- **回帰テスト網羅強化（v0.37〜v0.43 検証）**: ユーザー停止時の `partialText` 保持・`SIGTERM` 無視プロセスの強制終了・パレット英語キーワード検索（`model` → `エージェントを選択`）・`filesPanel` 検索 `Escape` クリアの自動テストを追加しました。

## 0.43.0

- **ファイル一覧検索の非同期競合防止と `Escape` クリア**: `filesPanel` の絞り込み検索に `searchSeq` を導入して同値復帰時の古い応答上書きを防止し、`Escape` での即時クリアに対応しました。

## 0.42.0

- **端末コマンドの `SIGKILL` エスカレーション & 出力スロットリング**: `SIGTERM` を無視するプロセスをタイムアウト/中断後 2 秒で確実に `SIGKILL` 終了（終了時タイマー解除付き）し、高頻度 stdout 時の `onText` 更新を 120ms 間隔に間引いて SSE 負荷を抑制しました。

## 0.41.0

- **動画 Object URL リーク防止・duration 安全性・分割パネル改善**: `media.mjs` で映像再選択前に既存 Object URL を解放し、`duration` 未確定（`NaN`/`Infinity`）時のシークを保護しました。`inspector.mjs` の未知タブ時の安全フォールバックと、`#split` での `Home` キー既定幅リセットに対応しています。

## 0.40.0

- **Studio 動画許可判定のゼロ割当化と期限切れチケット掃除**: `studio-media.mjs` の `permits()` で一時配列生成を廃止し、`studio.mjs` で新規チケット作成前に期限切れ（15 分超）の `briefs` エントリを回収するようにしました。

## 0.39.0

- **コマンドパレットの日英キーワード検索・優先度付け**（`earendil-works/pi` #13398）: `⌘/Ctrl+K` で `model`・`diff`・`terminal`・`todo`・`theme`・`broadcast`・`shortcuts` などの英語キーワード検索に対応し、優先度で主要操作（例: `model` → エージェントを選択）を上位表示します。

## 0.38.0

- **ユーザー停止時の途中応答保持**（`hermes-agent` #173288）: ユーザーがストリーミング途中で停止した際に、受信済みの安全な途中テキストを `partialText` として停止通知の上に保持表示します（異常終了・長さ打ち切り応答の非保存契約と完了済み履歴の分離は維持）。

## 0.37.0

2026-12-20 の上流最新 PR（`t3code` #60591 / `hermes-agent` #173287）を取り込みました。

- **未解決コンフリクトマーカーのコミット拒否**（`t3code` #60591）: `.gitattributes` で `-diff` が指定されて `git diff --check` が素通りするファイルでも、`<<<<<<<` / `>>>>>>>` マーカーを検出してコミットを中止します（7 文字以上のカスタム幅対応）。
- **ブラウザ Storage 例外耐性**（`hermes-agent` #173287）: `localStorage` / `sessionStorage` への 22 箇所の直接アクセスを `storageGet` / `storageSet` / `storageRemove` 経由に統一し、容量上限・プライベートブラウズ制限時でも送信・スレッド切替・設定操作が落ちないようにしました。

## 0.36.0

- **`docs/ade.md` 同期（v0.23〜v0.35 反映）**: 部分承認・容量ゲージ・コードフェンスパス表示・`@` 補完キーボード操作・サイドバー矢印移動・`Escape` 1 回閉鎖・フォーカス復元・秘密情報伏せ字化・スレッド JSON エクスポートを操作早見表に反映しました。

## 0.35.0

- **注釈キャンバスの `pointercancel` 対応・パレット `Escape` 即時閉鎖 & E2E 回帰網羅強化**: ドラッグ中断時に矢印状態が残らないよう `pointercancel` を処理し、コマンドパレット / Quick Open の検索欄（`type="search"`）で `Escape` 1 回で即座に閉じて元要素へフォーカス復元するようにしました。Playwright E2E にトースト `role`、`@` 補完キーボード操作、コマンドパレット空結果表示、ダイアログ閉鎖後のフォーカス復元の自動検証を追加しました。

## 0.34.0

- **外部エージェント検出のディレクトリ誤認識防止 & `/help` 整備**: `PATH` 上に CLI と同名のディレクトリ（例: `codex/`）が存在する場合に `X_OK` のみで誤検出していた問題を `statSync().isFile()` で修正しました。`local.mjs` の `/match` と `/help`（`/status` 別名表記）も整理しています。

## 0.33.0

- **`checks.mjs` / `pr.mjs` 堅牢化と順序回帰テスト**（`orca` #73843 / `t3code` #59956）: `nodeProcess` の起動エラー時にタイマーと `abort` リスナーを確実に解放し、長大ログの切り詰めを UTF-8 安全かつ V8 スライス解放付きに変更しました。`gh pr view` の子 Git 環境にも非対話・遅延フェッチ抑止を伝播し、同一ミリ秒スレッド作成順の回帰テストを追加しています。

## 0.32.0

- **モーダル / 検索バーのフォーカス復元と通知ロール強化**（`hermes-agent` #173119）: ダイアログ（`⌘/Ctrl+K`, `⌘/Ctrl+P`, `?` 等）およびスレッド内検索バーを閉じた際に元の要素へフォーカスを戻します。トースト通知に `role="status"` / `role="alert"` を付与しました。
- **同一ミリ秒更新時のスレッド並び順決定性修正**: v0.21 のインクリメンタルサマリー索引で失われていた SQLite の `rowid DESC` タイブレーカーを `orderById` で復元し、同一ミリ秒に作成された複数スレッドの順序ズレ（デモ起動時等）を解消しました。

## 0.31.0

- **`@` 補完ポップアップのキーボード操作と非同期競合防止**: `ArrowUp` / `ArrowDown` / `Enter` / `Escape` での候補選択・解除に対応し、スレッド切替や高速入力時の古い補完応答の上書きを `mentionSeq` ガードで防止しました。

## 0.30.0

- **`watch()` 切断検知・Quick Open 競合防止・`tok/s` スパイク抑止**: 切断済み応答で 20 秒待機しないよう `watch()` をガードし、Quick Open の非同期検索にシーケンス番号を導入して古い応答の上書きを防止しました。実行直後（300ms 未満）の異常な `tok/s` 表示とパレット空結果時の空白表示も修正しています。

## 0.29.0

- **Fork タイトル整理と Lineage/進捗バーの不要更新削減**（`t3code` #60061 / `orca` #74080）: 分岐スレッドを再分岐しても ` の分岐` が重複しないようにし、無題スレッドでは先頭のユーザー発言から分岐タイトルを生成します。系統バー・チェックリスト・バックグラウンド処理バーの不要な `Map` 割当と空 `replaceChildren()` を省略しました。

## 0.28.0

- **差分描画・ファイル一覧・行数カウントの最適化**（`orca` #74019 / #74022）: `countLines()` をゼロ割当ループに統一し、`diffView()` の変更箇所アンカー収集を DOM 再走査なしで構築、ファイル一覧の Git ステータス照合を `Map` による O(1) 検索に変更しました。

## 0.27.0

Orca / Hermes Agent の最新 PR を参考に、以下の改善を取り込みました。

- **Markdown ブロックの単一パス生成**（`orca` #74052）: `space` トークンの `null` 配列や不要な平坦化処理を省き、トップレベル・引用・リストの描画を単一パス化しました。
- **端末出力コピー時の共通インデント除去**（`orca` #74035）: 分割済み行の単一パスで共通の左余白のみを取り除き、インデントなし・空白のみの出力はそのまま保持します。
- **バックグラウンドプロセス管理のクリーンアップ安全化**（`orca` #74049 / #74080）: `SIGTERM` 終了時に遅延 `SIGKILL` タイマーを確実に解除し、完了済み履歴の上限（24 件）と空リスト配列の再利用を導入しました。
- **サイドバースレッドのキーボード移動**（`hermes-agent` #173119）: `ArrowUp` / `ArrowDown` / `Home` / `End` キーでスレッド一覧内のフォーカスを移動できます。

## 0.26.0

Orca / T3 Code / Hermes Agent の最新 PR を参考に、以下の改善を取り込みました。

- **コードブロックのファイルパス表示**（`t3code` #60127）: ```` ```ts /abs/path/file.ts ```` や `./src/...`、`title="..."` 付きのコードフェンスで、言語名の横にファイル名バッジ（ホバーでフルパス）を表示します。
- **片側・同一差分の高速パス**（`orca` #74005）: 新規作成・全削除・同一内容の比較で `diffLines` テーブル確保を省略し、O(1) で差分を返します。
- **PR 下書きのパス重複排除**（`t3code` #60081）: 同一ファイルを複数回反映したスレッドでも、生成される PR 下書きの変更一覧に 1 パス 1 行のみ出力します。
- **空キュー時の再割当・DOM 更新スキップ**（`orca` #74080）: 状態ポーリング時の空キュー配列生成と不要な `replaceChildren()` 呼び出しを削減しました。
- **E2E 回帰検証追加**（`hermes-agent` #173093）: `/compact` 実行後にサイドバーでアクティブスレッドの選択ハイライトが維持されることと、コードフェンスのファイル名バッジ表示をブラウザ E2E に追加しました。

## 0.25.0

Orca / T3 Code / Pi / Hermes Agent の最新 PR を横断調査して以下の改善を取り込みました。

- **ファジー検索ランキング強化**（`earendil-works/pi` #13302）: Quick Open（`⌘/Ctrl+P`）およびクイックアクセス（`⌘/Ctrl+K`）で、語頭アンカーと語順入替（`opus55` / `55opus`）に対応し、目的のモデルやファイルを上位に表示します。
- **`/compact` の削減量表示と空圧縮抑止**（`t3code` #60124 / `hermes-agent` #173036 / #173056）: 圧縮前後のバイト数・削減率（例: `→ … / −85%`）を記録し、意味のない連続圧縮を防ぎます。圧縮時には処理済みの差分統計キャッシュも解放します。
- **SQLite トランザクション失敗時の元エラー保持**（`t3code` #60085）: 自動ロールバック後の二次的な `ROLLBACK` エラーで元の失敗原因（ディスクフル等）が覆い隠されないようにしました。
- **混在改行エディタの LF 保持正規化**（`orca` #74069）: 純 LF ファイルでの不要な全置換を避けつつ混在 CR/CRLF を整理します。
- **停止済み実行のワンクリック再入力**（`hermes-agent` #173112）: ユーザー停止メッセージから直前の依頼文をワンクリックで入力欄に戻せます。

## 0.24.0

- `npm run test:ade` に `scripts/ade-enhancements-browser.mjs` を追加し、Broadcast Mode・`/todo` チェックリスト・秘密情報検知/伏せ字化・スレッド内検索（`Aa`）・ショートカット一覧（`?`）・Quick Open（`⌘/Ctrl+P`）・複数ファイルタブ・CJK 裸 URL 境界分割・差分チャンク単位の部分承認（ディスク内容照合含む）・Repo Care パイプラインを実ブラウザで自動検証できるようにしました。

## 0.23.0

- **差分チャンク単位の部分承認（Hunk 選択反映）**: 1 ファイルに複数の変更箇所がある提案で、反映したいチャンクだけを個別にチェックして適用でき、そのまま「反映を戻す（undo）」にも対応しました。
- **スレッド容量ゲージ & `/compact` 提案**: 8 MiB 上限に対して 50% 以上になるとステータスバーに容量比率を表示し、クリックで古い履歴を圧縮（`/compact`）できます。
- **スレッド JSON エクスポート**: スレッドメニューから `tactixcore-ade-thread/v1` 形式で会話を JSON コピーできます（注釈画像本体は含めずフラグのみ保持）。

## 0.22.0

- **複数ファイルタブ**（t3code #60004）: 「ファイル」タブで直近に開いた最大 6 ファイルをタブとして保持し、ワンクリックで切り替え・閉じることができます。
- **Quick Open（`⌘ / Ctrl + P`）& アクティブ面のコピー（`⌘ / Ctrl + Shift + C`）**（t3code #52141）: 現在のリポジトリおよび兄弟リポジトリのファイルを即座に開け、作業パネルで表示中のファイルパスや PR URL をワンキーでコピーできます。
- **差分からの直接ファイルオープン & 差分スコープ記憶**（orca #42647 / t3code #53158）: 差分画面や適用済み変更ファイルカードから直接ファイルを開け、「変更」パネルのフィルタ（すべて / 提案 / Git）を記憶します。
- **ストリーミング中の入力欄チラつき防止**（t3code #57122）: 実行中にプロンプトを入力している間は不要なコントロール再構築を避け、キュー欄だけを更新するようにしました。
- エディタでの **`Shift + Tab` 逆インデント** と、`/help` の最新コマンド一覧（`/todo`・`/compact`・`/dev`）を反映しました。
- **厳格 CSP 準拠**: 追加 UI 内のインライン `style` 属性をすべて CSS クラスへ移行し、`style-src 'self'` 違反をゼロにしました。

## 0.21.0

- **SQLite キャッシュ上限 & 差分統計キャッシュ & インクリメンタルサマリー**（orca #63841 / t3code #60009）: SQLite のページキャッシュを 8 MiB に制限し、`updated` インデックスを追加しました。スレッド保存時に全スレッドの `json_extract()` を再実行しない O(1) サマリー索引と、10 分間アイドル解放付きの差分行数キャッシュを導入しています。
- **まとめて差分表示（Combined Diff）**（orca #64541）: 「変更」パネルから複数の確認待ち変更案を 1 画面に展開して連続レビューし、まとめて反映・却下できるようにしました。
- **`STALE` 対応 PR ステータスカード**（t3code #60001 / #59730）: GitHub の `STALE` チェックを合格扱いせず待機/期限切れとして判定し、取得できないラベルは空配列と区別して `null` のまま保持します。「変更」パネルから現在のブランチの PR 状態を確認できます。

## 0.20.0

- **ネストされた作業ツリーの誤削除防止**（orca #72697）と**変更件数のサマリー表示**（orca #72364）: `ade/*` 作業ツリーの点検時および削除直前に `git worktree list` を再照合し、内部に別作業ツリーがある場合は削除を中止します。未コミット・管理外ファイルが多い場合は先頭15件と総件数を表示します。
- **コンポーザー内の秘密情報検知・ワンクリック伏せ字化**（t3code #57906）: 貼り付けた API キーや秘密鍵を送信前にローカルで検出し、ワンクリックで `[REDACTED_SECRET]` に置換できる警告チップを表示します。
- **キュー編集戻し**（t3code #56026）: 実行待ちキューの項目をスラッシュコマンドも含めそのまま入力欄に戻して編集できるようにしました。
- **直前スレッド切替（`Ctrl + \``）**（orca #56490）と**ウィンドウフォーカス時の Git/作業ツリー再同期**（orca #63808、60秒間隔でスロットル）を追加しました。
- **Repo Care（品質点検）スターターパイプライン**（t3code #59781）を追加し、Git 状態確認・テスト・公開検査の点検フローをワンクリックで開始できるようにしました。

## 0.19.0

T3 Code / Orca の実際の Issue・PR・実装を調査して見つかった信頼性・日本語対応・UX の改善を取り込みました。

- **Git メンテナンス嵐・遅延フェッチ防止**（t3code #59956）: ADE の Git 呼び出し、構文/テスト実行、端末・バックグラウンドプロセスの環境に `maintenance.auto=false` / `gc.auto=0` / `GIT_NO_LAZY_FETCH=1`（読み取り系）を適用しました。
- **macOS NFC/NFD 正規化と濁点・母音記号を保つ検索**（t3code #60013 / orca #65253）: ファイル検索・`@` 補完・クイックアクセス・スレッド/アーカイブ検索・スレッド内検索で `が`/`か`・`パ`/`ハ`・母音記号を区別しつつ、濁点付きファイル名やアクセント付きラテン文字を正しく一致させます。
- **Fork 時の元リポジトリ・系統タイトル保持**（t3code #59996 / #59707）: 兄弟リポジトリ上のスレッドから分岐したときに元リポジトリと親スレッドタイトルを維持するようにしました。
- **Markdown の CJK 裸 URL 境界分割**（orca #73865 / #73836）: `https://example.comを確認` のように直後に日本語・中国語・韓国語が続く裸 URL で後続の本文がリンクに飲み込まれないようにしました（`/2024年夏季` や日本語パスは維持）。
- **端末出力の UTF-8 境界安全化と文字列メモリ解放**（orca #73843）: マルチバイト文字の途中切断を防ぎ、上限切り詰め時に巨大な元文字列を V8 が保持しないようフラット化しました。
- **音声入力＋送信の競合防止**（orca #73889）: 録音中に送信したときは認識完了を待ってから送信し、スレッド切替時は録音を自動停止して別スレッドへ誤入力されないようにしました。
- **スレッド内検索バーの改善**（orca #73819）: 大文字・小文字区別（`Aa`）切替を追加し、条件変更やスレッド切替時に古い件数が残らないようにしました。
- **注釈エディタからの直接「引用して質問」**（orca #73859）と**重複成功トーストの整理**（orca #73896）を行いました（注釈画像は引き続き端末内のみ保存・非送信）。

## 0.18.0

- [ADE](docs/ade.md) の差分ビューで変更チャンクから直接**インラインレビューコメント**を書いて引用チップに追加できるようにしました。複数ファイルの変更案があるときは「すべて反映」「すべて却下」の一括操作も利用できます。
- スレッド内の確認事項を管理する**チェックリスト（`/todo`、追加・完了切替・削除）**を追加しました。
- 設定から**送信ショートカット（`Enter` / `⌘ or Ctrl + Enter`）**を切り替えられるようにし、`?` キーまたはメニューから開けるキーボードショートカット一覧を追加しました。
- 端末タブに指定間隔でテストやコマンドを再確認する軽量なローカル定期チェックを追加しました。
- 既存の CLI、分析計画、成果物照合、改善候補と準備状況の連携形式に変更はありません。

## 0.17.0

- [ADE](docs/ade.md) でサイドバーのプロジェクト切替や新規スレッド作成ダイアログから兄弟リポジトリ（`tactixcore-code` / `tactixcore-harness` / `soccer-harnessrouter`）をスレッド単位で切り替えられるようにしました。各リポジトリでの専用 Git 作業ツリー作成にも対応します。
- 端末タブに**バックグラウンドプロセス管理**を追加しました。`--allow-tests` 起動時に確認を経て常駐プロセスを最大2件まで起動し、稼働時間・リアルタイムログの確認とワンクリック停止を行えます。
- スレッド内メッセージ検索（`⌘ / Ctrl + Shift + F`）、最後の自分の発言へのジャンプ、会話を Markdown ファイルの変更案として保存する機能を追加しました。
- コンポーザーに**音声入力（Web Speech API ディクテーション）**を追加しました（対応ブラウザのみ表示、マイク権限は同一オリジンのみ許可）。
- 既存の CLI、分析計画、成果物照合、改善候補と準備状況の連携形式に変更はありません。

## 0.16.0

- Pi パッケージ（`@earendil-works/pi-ai` / `pi-coding-agent` / `pi-tui`）を **1.10.0** に更新し、`diff` 9.0.0・`marked` 18.4.2・`typebox` 1.4.10・`playwright-core` 1.66.1 を含む依存パッケージを最新化しました。Pi 1.10.0 のネイティブ `session.steer()` にも対応しています。
- [ADE](docs/ade.md) にリアルタイム出力付きの**端末（ターミナル）タブ**を追加しました。`--allow-tests` 起動時に確認を経てプリセットコマンドや任意コマンドを実行し、出力をそのまま引用・再実行できます。
- 「変更」パネルから直接**Git コミットの作成**と **Conventional Commits 形式の PR 下書き / `gh pr create` コマンド生成**を行えるようにしました。
- サイドバーのグループフィルタ（すべて / dev / worktree）とアーカイブ済みスレッドの検索を追加しました。
- ダイアログでの数字キー（`1`〜`9`）による即選択、スレッド直リンクのコピー（`/?thread=...`）、ステータスバーの生成速度（`tok/s`）とターン別トークン・費用内訳ダイアログを追加しました。
- 既存の CLI、分析計画、成果物照合、改善候補と準備状況の連携形式に変更はありません。

## 0.15.0

- [ADE](docs/ade.md) のピッチ図と手元の試合映像に矢印・テキスト注釈を描いてローカルメモとして保存できるようにしました（注釈画像は外部や Pi へ送信しません）。
- 回答テキストからの部分引用チップ（クリックで元の発言へジャンプ）と、変更案の `+追加 / -削除` 行数を1行で表示するスリムな変更ファイルカードを追加しました。
- 画面共有マスク（Broadcast Mode）を追加し、チーム名・選手名・ローカルパス・費用・ウィンドウタイトルをワンクリックで伏せられるようにしました。
- 専用 Git 作業ツリー（`ade/*`）を削除する前に、未コミット変更と `.env` などの Git 管理外ローカルファイルを警告表示して安全に削除できるようにしました。
- 実行中エージェントへの途中修正（Steering）、ドラッグ並び替え可能な実行キュー、および履歴を要約圧縮する `/compact` を追加しました。
- スレッドの親子系統（Lineage）表示、スレッド直下のインライン進捗表示、外部コーディングエージェント（Codex / Claude Code / OpenCode / Orca）へのハンドオフコマンド生成、スターターパイプライン、`@` によるファイル・兄弟リポジトリ参照を追加しました。
- 既存の CLI、分析計画、成果物照合、改善候補と準備状況の連携形式に変更はありません。

## 0.14.0

- [ADE](docs/ade.md) の通常起動で Strategy Navigator の dev を開きます。CLI とログインを共有し、閲覧できるチームと試合を検索できます。接続を無効にするには `--studio off` を指定します。
- 同じチームの1〜5試合を選び、局面別の注釈、映像、分析履歴を比較できます。dev の映像は利用者が読み込みを選んだときに分割転送します。
- 確認した集計から専用のスレッドを作れます。Pi への添付は送信ごとに確認し、添付を外した会話には集計付きのやり取りを含めません。
- CLI と ADE でログインが切り替わったときに、以前の認証更新で新しいセッションを上書きしないようにしました。
- デモとオフライン起動では Studio に接続しません。既存の CLI、分析計画、成果物、改善候補の連携形式に変更はありません。

## 0.13.0

- [ローカル ADE](docs/ade.md) を追加しました。`tactixcore-code ade --demo` で架空の試合とコードレビューの両方を試せます。
- シュート位置、累積 xG、手元の映像を照合できます。5つの分析経路で計画と成果物を確認し、改善候補を現在の Skill と比較できます。
- スレッドの再開、分岐、比較と、専用の Git 作業ツリーに対応しました。Pi の操作範囲を選べます。変更案は差分の確認と承認を経て反映します。
- JavaScript と JSON の構文チェックに対応しました。信頼できるプロジェクトでは `--allow-tests` と実行時の確認を経て `node --test` を利用できます。
- 既存 CLI のコマンド、分析計画、成果物照合、改善候補と準備状況の連携形式は維持しています。ADE の履歴は CLI の Pi セッションと別に保存します。

## 0.12.0

- `doctor --playground DIR` による 5 種類の分析の準備状況を `soccer-code-readiness/v1` で返します。
- OpenRouter 用の dotenv には `--key-file` を推奨します。保存済みのファイル参照は移行不要です。
  以前の版に戻す場合は `node -- bin/tactixcore-code.mjs doctor --env-file PATH` で照合できます。

## 0.11.0

- `run … --dry-run` が `soccer-analysis-plan/v1` を返します。
  `--expected-plan-sha256` で確認済みの計画に限定して実行できます。
- `reports verify` が実行記録と出力を照合し、`soccer-verified-report/v1` を返します。
  旧版の出力は変更しません。重複フラグや対象外の選手・対戦相手は入力時に拒否します。
- Code の更新後は計画を再確認してください。確認済みの版が異なると実行が止まります。

## 0.10.0

- `capabilities` で製品版と対応する契約を確認できます。
- `improve export` は候補を照合し、`soccer-skill-candidate/v1` として要約を返します。
  保存済みの正常な候補 ID は維持します。再スキャン時は既存の記録も検証します。

## リリース前の確認

1. `npm version X.Y.Z --no-git-tag-version --ignore-scripts` で製品版と lockfile を揃えます。
2. `npm test`、`npm run check:public`、`git diff --cached --check` を実行します。
3. `npm pack --ignore-scripts` の内容を確認し、一時領域へインストールして `--version` と
   `capabilities` を照合します。連携時は [Router の結合テスト](https://github.com/muratataturo/soccer-harnessrouter)
   で計画、出力、再送時の動作も確認します。
4. 受入後にリリースするコミットにだけ `vX.Y.Z` を付けます。
