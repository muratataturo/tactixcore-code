# TactixCore Code

試合の分析からエージェントの開発までを、同じプロジェクトで進めるためのツールです。ブラウザで使うローカル ADE と、ターミナルで使う CLI があります。

[ADE の使い方](docs/ade.md) · [変更履歴と互換性](CHANGELOG.md) · [分析入力と成果物](docs/analysis-inputs.md) · [PR 計画](docs/pull-request-plan.md)

## ADE で Strategy Navigator のチームを開く

Node.js 22.19 以上を用意し、信頼できるリポジトリのルートで実行してください。通常起動で Strategy Navigator の **dev** を開きます。

```sh
npm ci --ignore-scripts
node bin/tactixcore-code.mjs ade
```

「チーム」からログインすると、dev で閲覧できるチームと試合が表示されます。CLI でログイン済みなら同じ認証を使います。チームを検索するには入力欄で `/dev チーム名` を実行します。最大5試合を比較でき、注釈の時刻から映像を確認できます。

![dev のチーム一覧と試合検索への入り口。画面のチームと試合は架空のものです。](docs/images/ade-studio.png)

チームの閲覧には Pi のキーは不要です。「スレッドで開く」で集計を端末に保存し、Pi に送る範囲を確認できます。Pi への送信には OpenRouter のキーと利用料が必要です。[試合の選択・映像の転送・Pi に渡す情報](docs/ade.md) を確認してください。

| 用途 | 起動コマンド |
| --- | --- |
| dev を開く | `node bin/tactixcore-code.mjs ade --studio dev` |
| Studio への接続を無効にして開発する | `node bin/tactixcore-code.mjs ade --studio off` |
| 架空のシュートとコード変更例を試す | `node bin/tactixcore-code.mjs ade --demo` |
| 自分のプロジェクトをオフラインで開く | `node bin/tactixcore-code.mjs ade --workspace DIR --offline` |

## インストール

Node.js 22.19 以上と npm を用意し、このリポジトリのルートで実行します。

```sh
npm ci --ignore-scripts
node bin/tactixcore-code.mjs --help
node bin/tactixcore-code.mjs capabilities
```

どのディレクトリからでも `tactixcore-code` で起動するには、同じリポジトリのルートで次を実行します。アップデート時も同じコマンドで最新版を再インストールできます。

```sh
npm install --global --ignore-scripts --install-links .
command -v tactixcore-code
tactixcore-code --version
tactixcore-code --help
```

インストール後に zsh でコマンドが見つからない場合は、`rehash` を実行してから再確認します。まだ見つからない場合は、`npm prefix --global` が返すディレクトリの `bin` が PATH に含まれているか確認してください。

### 使用する Skill の準備を確認する

```sh
tactixcore-code doctor --playground /path/to/playground
```

5 種類の分析で必要なファイルとディレクトリをローカルで調べます。
`soccer-code-readiness/v1` の `skills` から使いたい Skill を探し、`missing` を確認してください。
映像レビューでは `entrypoint` に `bundled`（同梱）または `playground`（作業領域側）が表示されます。

| `missing` の値 | 確認する場所 |
| --- | --- |
| `adk_entrypoint` | `dataset_collector/<エンジン>/src/<エンジン>/cli.py` |
| `adk_python` | 各エンジンまたは `dataset_collector` 直下の `.venv/bin/python` |
| `output_parent` | 書き込み可能な `temp/ownanalysis`、`temp/enemyanalysis` または `temp/playeranalysis` |
| `python3_on_path` | PATH の絶対ディレクトリにある実行可能な `python3` |
| `review_skill` | 対象の `SKILL.md`、`cli-contract.json`、スクリプトとテンプレートの対応 |
| `review_parent` | 監査済み素材を置く `temp/artifacts/runs/<Skill名>/` の存在と書込権限 |

診断の成功は終了コード 0 です。未導入の Skill がある場合も一覧を返します。
Python やモデルは起動せず、動画も読みません。映像レビューには Python 3.11 以上が必要です。
版は `python3 --version`、実際の試合の入力は `run … --dry-run` で別途確認してください。
キーを調べる場合のみ `--key-file PATH` を追加します。指定したファイルを利用できない場合と
作業領域を開けない場合は終了コード 1 です。

## Studio MCP（OAuth 認証・動画・トランジション注釈取得とキャッシュ管理）

以下はターミナル版の機能です。ADE では dev だけを読み取り専用で使います。任意のディレクトリから Studio API の MCP エンドポイントへ OAuth (PKCE + DPoP) で接続し、動画メタデータ・動画ファイル・トランジション注釈を取得できます。認証情報とキャッシュはユーザープロファイル（`~/.config/tactixcore-code/studio-auth.json`, `~/.config/tactixcore-code/studio-cache/`）に保存されるため、作業ディレクトリに依存しません。

### Pi 会話セッション内での操作

- **スラッシュコマンドで直接実行（LLM を経由せず即実行）**:
  - `/studio login`（ブラウザで OAuth 認可を実行。本番は `/studio login prd`）
  - `/studio status` / `/studio logout`
  - `/studio workspaces`（認可済みワークスペース一覧）
  - `/studio fetch <team_id> <workspace_id> [--no-video] [--refresh]`（動画メタデータ・注釈・動画を一括取得。キャッシュ済みなら再利用し、ローカルに無い場合は自動再取得）
  - `/studio cache`（キャッシュ件数・容量確認）
  - `/studio clean`（全キャッシュ削除） / `/studio clean --videos-only`（動画バイナリのみ削除しメタデータ・注釈は保持）
- **自然言語で Pi に依頼（`studio_mcp` ツールを自動呼び出し）**:
  - 例：「Studio のワークスペース一覧を見せて」「`team_id/workspace_id` のトランジション注釈と動画を取得して」「ローカルの動画キャッシュをクリーンして」

### CLI から直接実行

```sh
tactixcore-code studio login --environment dev
tactixcore-code studio teams --environment dev
tactixcore-code studio games --environment dev --team TEAM_ID
tactixcore-code studio fetch --environment dev --team TEAM_ID --game GAME_ID
tactixcore-code studio cache
tactixcore-code studio cache-policy --max-gb 20 --max-age-days 14 --install-schedule
tactixcore-code studio clean --policy
tactixcore-code studio clean --videos-only
```

`studio login` / `teams` / `games` / `fetch` は進捗（動画ダウンロードの進捗バー・速度・ETA、キャッシュ SHA-256 検証、ステップ経過、OAuth 待機残り時間）を `stderr` に表示し、`stdout` は機械可読な JSON のまま保ちます。進捗表示を抑止したい場合は `--quiet` を指定してください。

動画は GCS が原本のため、ローカルキャッシュ（`~/.config/tactixcore-code/studio-cache/`）は既定で **最大 20 GiB・14日間** を上限として `studio fetch` 時に古い試合から自動 LRU 削除されます（取得中の試合は保護されます）。`studio cache-policy --install-schedule` で macOS `launchd` による毎日の定時クリーンも有効化できます。

## Pi の対話画面を開く

初回だけ OpenRouter キーが入った外部 dotenv の場所を登録します。その後は、編集したいプロジェクトのディレクトリで起動します。

```sh
tactixcore-code configure --key-file /path/to/tactixcore-playground/.env
tactixcore-code
```

Pi の画面で普通に入力すると、同じ会話のまま続けられます。組み込み Skill は `/skill:` で選べます。コーディング用ツールは起動ディレクトリ内の閲覧・編集・作成に使えます。モデルにはシェル実行を公開していません。終了は空の入力欄で Ctrl+D、または `/quit` です。

フッターにはこのセッションの入力・出力トークン、OpenRouter が返した累計費用（USD）、コンテキスト使用率、実際のモデルを表示します。`/usage` でリクエスト件数、キャッシュ・推論トークンの内訳を確認できます。値の末尾の `+` は一部未取得、`—` は取得できた値がないことを表します。費用には、この Pi セッション内で実行された OpenRouter リクエストを集計します。

入力欄の近くでは思考・回答・Web 検索などの状態を、マスコットのマークと1行の文字で表示します。`/mascot` を開くと、矢印キーまたは 1〜6 キーで全6ポーズを大きく確認できます。画像表示を有効にした Orca や Kitty 対応端末のプレビューは PNG で、その他の端末では文字セルのイラストで表示します。`TACTIXCORE_REDUCED_MOTION=1 tactixcore-code` では状態ごとにマークを固定します。

## 長い対話とセッションの調査

対話モードとワンショットの出力上限は1リクエストあたり16,384トークンです。必要に応じて `tactixcore-code --max-output-tokens 24576` で調整できます。コンテキストが上限に近づくと、Pi が古い会話を要約し、最近の会話を残します。`/compact` で手動圧縮を実行できます。圧縮はモデルを1回以上呼び出すことがあります。

OpenRouter には対話ごとの識別子を渡し、対応プロバイダーの短期キャッシュを再利用しやすくしています。キャッシュが命中した場合は `/usage` の Cache read に反映されます。

```sh
tactixcore-code sessions list
tactixcore-code sessions inspect SESSION_ID
tactixcore-code sessions path SESSION_ID
tactixcore-code --resume SESSION_ID
```

対話は Pi の JSONL 形式で `~/.config/tactixcore-code/agent/sessions/` に保存します。環境変数 `XDG_CONFIG_HOME` を設定した場合はその配下を使います。JSONL には依頼、応答、ツール結果が含まれます。記録しない対話は `tactixcore-code --no-session` で起動します。Pi の `/resume` で保存済みの対話を再開できます。

保存済みの対話を終了すると、最後に `tactixcore-code --resume SESSION_ID` を表示します。元の作業ディレクトリと会話に戻り、保存された OpenRouter の使用量も復元します。

`sessions inspect` は本文を出さず、モデル、終了理由、トークン、OpenRouter が返した費用、圧縮結果、トレース ID を JSON で返します。分析用ログは同じ設定ディレクトリの `diagnostics/` に保存します。OpenRouter の費用を確認する場合はこのログを参照してください。

## 並列調査

Pi が、互いの結果に依存しない複数の調査を並列化できると判断した場合、`parallel_research` を使います。1ターンに1バッチ、2〜3個のサブエージェントが現在のワークスペースを読み取り専用で調べます。親の Pi が結果を統合し、必要な編集を行います。サブエージェントの推論もセッションの使用量とトレースに含まれます。並列機能をオフにするには `tactixcore-code --no-parallel` で起動します。

設定ファイルに保存するのは dotenv のパスです。OpenRouter キーは起動のたびに元ファイルから読みます。1回だけ別の設定を使う場合は `tactixcore-code --key-file PATH` を使えます。

## OpenRouter と Pi

`--key-file` にリポジトリ外の dotenv を指定すると、`OPENROUTER_API_KEY` を実行時に読みます。すでに環境変数を設定している場合は省略できます。ファイルを明示した場合は、そのファイルを使います。

旧オプション `--env-file` は Node.js が CLI の起動前に処理する場合があります。
既存のスクリプトでは `--key-file` へ置き換えてください。旧表記を使い続ける場合は
`node -- bin/tactixcore-code.mjs doctor --env-file PATH` のように Node のオプションを区切ります。
保存済みのプロファイルはそのまま使えます。

```sh
tactixcore-code doctor --key-file ../tactixcore-playground/.env
tactixcore-code check-openrouter --key-file ../tactixcore-playground/.env
tactixcore-code pi --key-file ../tactixcore-playground/.env \
  --prompt '守備の振り返りで確認する観点を3つ挙げて'
```

- `doctor` はキーの形式をローカルで確認します。
- `check-openrouter` は認証とキーの残り利用上限を照会します。モデル推論なしで確認できます。 [OpenRouter キー情報 API](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key)
- `pi` はワンショットの対話です。既定の `agentrouter/auto` は OpenRouter の `openrouter/auto` に解決します。既定の `triage` では軽量モデルを候補にします。固定モデルを試す場合は `--model openai/gpt-5-nano`、戦術統合向けには `--stage synthesis` を指定できます。Pi の既存設定や対話履歴は使いません。 [OpenRouter Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router)

```sh
tactixcore-code skills list
tactixcore-code skills show soccer-ownteam
tactixcore-code pi --key-file ../tactixcore-playground/.env \
  --skill soccer-ownteam --prompt '試合の分析に用意すべき入力は？'
```

`pi --skill` は組み込み Skill の手順を会話に追加します。分析の実処理は以下の `run` または `pi --analysis-input` で開始できます。Pi に送る依頼文には、OpenRouter に送信可能な内容だけを入力してください。

## 実試合の分析

```sh
export TACTIXCORE_PLAYGROUND=/path/to/tactixcore-playground
tactixcore-code run soccer-ownteam --team TEAM_ID --game GAME_ID --input ownteam.json --dry-run
tactixcore-code run soccer-ownteam --team TEAM_ID --game GAME_ID --input ownteam.json
tactixcore-code run soccer-opponent --team TEAM_ID --game GAME_ID --opponent OPPONENT_ID --input opponent.json
tactixcore-code run soccer-player --team TEAM_ID --game GAME_ID --player PLAYER_ID --input player.json
tactixcore-code pi --key-file "$TACTIXCORE_PLAYGROUND/.env" --skill soccer-ownteam \
  --team TEAM_ID --game GAME_ID --analysis-input ownteam.json --prompt '指定の試合を分析して'
```

`--input` は playground 内の JSON ファイルです。各 JSON の必須項目は [分析入力と成果物](docs/analysis-inputs.md) を参照してください。 `--dry-run` は入力、対象範囲、Python 環境を確認します。実行時は既存エンジン側で設定したモデルと認証を使います。OpenRouter のキーは分析子プロセスに継承しません。選手 Skill の強調トラックはコーチの本人確認が必要です。

`pi --analysis-input` では、チーム・試合・入力を検証した後に Pi へスコープ固定のツールを1つだけ渡します。ツールはその分析を1回実行できます。OpenRouter に返すのは成功・失敗の状態で、レポートと根拠はローカルに残ります。

### 確認した計画で実行し、後からレポートを照合する

0.11.0 から、`--dry-run` の対象と `plan_sha256` を確認してから実行できます。
下の例では表示されたハッシュを `PLAN_SHA256` に設定し、完了後に取得した
`directory` と `run_sha256` をそれぞれ `RUN_DIR` と `RUN_SHA256` に設定します。

```sh
tactixcore-code run soccer-ownteam --team TEAM_ID --game GAME_ID --input ownteam.json --dry-run
tactixcore-code run soccer-ownteam --team TEAM_ID --game GAME_ID --input ownteam.json \
  --expected-plan-sha256 "$PLAN_SHA256"
tactixcore-code reports verify --directory "$RUN_DIR" --expected-run-sha256 "$RUN_SHA256"
```

計画が変わった場合はエンジン起動前に停止します。検証はオフラインで行えます。
照合範囲と旧版の扱いは [分析入力と成果物](docs/analysis-inputs.md#分析前の照合) を参照してください。

### Vertex AI の映像レポートを練習で使う

自チーム分析では「ホーム」で試合の要点と両チームのシュートを確認し、時刻を押して元の映像を開きます。**映像で振り返る** を押すと、練習テーマごとに映像が止まり、次の練習と成功条件を確認できます。注目するスペースの番号を選び、同じ箇所を「3D・Lab」で見比べられます。

「次戦アクション」から根拠映像を2本並べ、注釈時刻を揃えて比較できます。**練習シートを保存** で文字のみの練習計画を、**図解シートを保存** で注釈付き写真と戦術図を含む資料を用意できます。図解シートは対象の場面で写真を取得できたときに表示されます。

「動画編集」では、映像を止めて図形やコメントを追加したり、2本を並べて再生したりできます。追加した指示は画面を閉じる前に **指示を保存** で書き出してください。元の映像と分析結果はそのまま残ります。

ADE の「成果物・GCS」から **映像付きZIPを保存** し、展開して `index.html` を開きます。ホームの **レポートを印刷** から、試合の要約や戦術図、練習プラン、映像一覧をA4のPDFとして保存できます。過去の結果には **保存データで新版を作成** を使えます。保存済みの映像と記録から別のレポートを作り、Vertex AIへの再送は行いません。対応条件と [CLIでの再生成例](docs/analysis-inputs.md#vertex-ai-の映像レポート) を確認してください。

### Antigravity CLI で自チームの映像をレビュー

```sh
tactixcore-code run own-team-match-review --team-id TEAM_ID \
  --video "/path/to/match.mp4"
```

MP4 パス、Veo URL、YouTube URL から対象の監査済み素材と試合 ID を参照して、`own-team-match-review` の9タブを生成します。抽出場面のレビューは `--sample --allow-antigravity-media` で開始できます。
セットアップ、入力例、詳細版バンドル、ローカル表示までの手順は [Antigravity 自チーム分析ガイド](docs/own-team-antigravity.md) を参照してください。

### 敵チーム分析の詳細レポート

```sh
tactixcore-code run opponent-scouting-gameplan --team-id TEAM_ID --opponent OPPONENT_ID \
  --video "MATCH_1" --video "MATCH_2"
```

Playground の敵チーム分析スキルの監査済み素材から9タブを生成します。最新テンプレートの参照とバンドルの登録手順は [敵チーム分析ガイド](docs/opponent-scouting-gameplan.md) を参照してください。

## 公開情報の検索

Pi の対話中は、例えば「JFAのU-18プレミアリーグ公式日程を検索して、公式ページを読んで」と依頼できます。Pi が `web_search` で出典候補を探し、`web_fetch` で公開ページの本文を確認します。検索に使った OpenRouter の使用量もセッションに記録します。

```sh
tactixcore-code web-search --key-file ../tactixcore-playground/.env --query 'JFA U-18 プレミアリーグ 公式日程'
tactixcore-code web-fetch --url 'https://www.jfa.jp/'
```

検索は公開クエリの引用候補を返します。ページを取得して、対象チームや年度を照合してください。 `web-fetch` は HTTPS のテキストまたは HTML の抜粋を返します。認証付き URL、プライベートネットワーク、リダイレクトを含むページは拒否します。 [OpenRouter Web 検索](https://openrouter.ai/docs/guides/features/plugins/web-search)

## テレメトリーと改善候補

`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces` を設定すると、OTLP/HTTP JSON でトレースを送れます。Pi の推論では要求モデル、実モデル、取得できたルーティング情報、トークン、費用を記録します。検索クエリ、依頼本文、非公開ファイルパス、キーは属性に含めません。分析では子プロセスに `TRACEPARENT` を渡します。Python 側の工程別 span にはエンジン側の計装が必要です。

```sh
tactixcore-code improve status --playground "$TACTIXCORE_PLAYGROUND"
tactixcore-code improve scan --playground "$TACTIXCORE_PLAYGROUND" --observations /path/to/reviewed-observations.json
```

`scan` は確認済みの構造化観察から候補を保存します。異なる3回以上のトレースで同じ所見が確認された場合に、組み込み Skill の更新案か根拠点検 Skill の新規案を出します。独立評価と昇格は今後の作業です。既存ランナーの STOP は `status` に表示し、CLI はランナーを起動・再開しません。 [観察の形式](docs/analysis-inputs.md#改善候補の観察入力)

### 改善候補をレビューに渡す

0.10.0 から、`scan` の `candidate_id` を使って候補の要約を取り出せます。
OpenRouter の設定やモデル呼び出しは不要です。

```sh
tactixcore-code capabilities
tactixcore-code improve export --playground "$TACTIXCORE_PLAYGROUND" --candidate "$CANDIDATE_ID"
```

出力は `soccer-skill-candidate/v1` の JSON 1件です。記録した所見、Skill の版と
候補の内容が一致するかをローカルで再検査し、照合用のハッシュと根拠数などを渡します。
動画、観察メモ、Skill 本文、個別の trace ID は送りません。
[出力項目と再試行手順](docs/analysis-inputs.md#改善候補の受け渡し) ·
[Soccer Harness Router](https://github.com/muratataturo/soccer-harnessrouter)

## 開発時の確認

```sh
npm test
npm run check:public
```

`check:public` はステージ済みのパスと既知の資格情報形式を確認します。配布には CLI 実装、組み込み Skills、npm 標準のメタデータを含めます。機密情報はリポジトリ外で管理してください。
