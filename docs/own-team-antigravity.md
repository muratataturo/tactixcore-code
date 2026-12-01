# Antigravity CLI による自チーム分析

TactixCore Code 0.8.1 では、`run own-team-match-review --team-id ID --video SOURCE` が自チーム分析スキルの詳細レポートを生成します。チームと映像が一致する監査済みバンドルを Playground から探し、試合 ID と根拠を使って9タブの参照レイアウトを表示します。

| 入力 | 実行する処理 | 成果物 |
| --- | --- | --- |
| 映像とチーム ID | 登録済みの監査済みバンドルを照合してレンダリング | 9タブ、24クリップ、監査済み指標、11ポジション、成長シート、攻守連動、12場面の3Dと Tactical Lab |
| 映像とチーム ID、`--sample --allow-antigravity-media` | 抽出した静止画を Antigravity で分析し、新しい試合 ID を発行 | 映像の観察、所見、時刻付きクリップ |

詳細分析は Playground の `.agents/skills/own-team-match-review/SKILL.md` に従って行います。新しい試合では事前に監査、ロールモデル調査、Blender 復元、Tactical Lab 用データとレポート内容の作成が必要です。

## 1. インストールと準備

Node.js 22.19.0 以上、Python 3.11 以上、データを置く Playground ディレクトリを用意します。Antigravity ランナーの Python スクリプトと HTML テンプレートは npm パッケージに含まれます。

```bash
npm install -g 'github:muratataturo/tactixcore-code#v0.8.1'
tactixcore-code --version
tactixcore-code skills show soccer-ownteam
cd /path/to/tactixcore-playground
export TACTIXCORE_PLAYGROUND="$PWD"
```

映像から始める場合は `ffmpeg`、`ffprobe` と、ログイン済みの公式 Antigravity CLI `agy` を PATH に置きます。Veo から取り込む場合は `curl`、YouTube には `yt-dlp` も使います。

```bash
command -v python3 ffmpeg ffprobe agy
agy models
```

モデル一覧に `gemini-4-neon-low` が表示されることを確認します。映像レビューで Google Antigravity に送られる入力は抽出した静止画、元映像での時刻、自チームの識別情報です。送信権限を確認した素材で `--allow-antigravity-media` を指定します。準備済み詳細版の組み立てはローカルで完結します。

## 2. 映像からサンプルレビューを作成する

`--team-id` に自チームの ID、`--video` に映像を指定します。3つの入力方法のうち、使う映像に合うコマンドを実行します。

```bash
# Veo
tactixcore-code run soccer-ownteam --team-id example-team \
  --video 'https://app.veo.co/matches/example-match-01/' --sample --allow-antigravity-media

# YouTube
tactixcore-code run soccer-ownteam --team-id example-team \
  --video 'https://www.youtube.com/watch?v=VIDEO_ID' --sample --allow-antigravity-media

# ローカル MP4
tactixcore-code run soccer-ownteam --team-id example-team \
  --video "$PWD/videos/example match.mp4" --sample --allow-antigravity-media > ownteam-result.json
```

- ローカル MP4 はカレントディレクトリからの相対パスか絶対パスで指定できます。
- 実行場所が Playground の外なら、`--playground /path/to/tactixcore-playground` または環境変数 `TACTIXCORE_PLAYGROUND` で成果物の保存先を指定します。どちらも省くとカレントディレクトリが保存先の基準になります。
- 自チームの識別には `--own-kit '自チームは紫のシャツ。相手はオレンジ。'`、レポートで使う表示名には `--team-name '自チーム名'` を追加できます。映像から自チームを識別できない場面は判定保留にします。
- 実行ごとに `match-<UUID>` を発行します。進行中は標準エラー、完了後は結果 JSON の `game_ids[0]` と実行フォルダーの `tactixcore-run.json` で確認できます。
- `--dry-run` は入力を検証し、一時的な試合 ID を表示します。ダウンロードや静止画の送信は行いません。
- 実行後の `coverage` は `sampled-video` です。ホームで代表場面と分析範囲を確認でき、所見の時刻ボタンから根拠クリップへ移動できます。所見の根拠は抽出した場面です。

入力 JSON は CLI にチーム・試合・映像の情報を渡す設定ファイルです。映像の直接指定では CLI がこの情報を組み立てます。既存の設定ファイルを使う場合は [分析入力と成果物](analysis-inputs.md#antigravity-の自チーム映像レビュー) を参照してください。

## 3. 詳細版を作成する

Playground の `.agents/skills/own-team-match-review/SKILL.md` で試合分析の手順を確認し、元映像から監査と復元を実施します。対象のチーム・試合IDを固定し、次の構成でバンドルを用意します。

```text
temp/artifacts/runs/own-team-match-review/example-match-01/
  report_data.json
  report_layout.json  または  report_template.html
  clips/clip_01.mp4 … clip_24.mp4
  thumbs/clip_01.jpg … clip_24.jpg
  evidence_frames/
  evidence_zoom/
  shot_audit/
  metrics/metrics_summary.json
  tactical_lab_scenes.json
  tactical_lab/index.html
  tactical_lab/api/catalog.json
  tactical_lab/api/scenes/
  blender_3d/reconstruction/
    viewer/index.html
    viewer/assets/<scene-id>.glb
    viewer/assets/<scene-id>.json
    <scene-id>/reference.mp4
```

- `report_data.json` の `schema` は `own-team-antigravity-full/v1`。 `team_id`、`game_id`、`source`、`clips`、`metrics` を入れます。 `source` は入力の HTTPS URL または正規化された絶対 MP4 パスです。各クリップの `id`、`clip`、`clip_sha256` は実ファイルに対応させます。
- `metrics/metrics_summary.json` は `report_data.json` の `metrics` と同じ内容にし、全候補の `candidate_audit`、`unresolved`、監査の `provenance` を入れます。各証跡の `artifact` と `stream` はバンドル内の相対パスで、対応するフィールドは `sha256` と `stream_sha256` です。
- `tactical_lab_scenes.json` の `scenes[]` に `id` と対応する `clip_id` を入れます。12場面の `id` を Tactical Lab のカタログ、GLB、3Dメタデータ、参照動画と揃えます。
- 同梱の [参照HTMLテンプレート](../runtime/own-team-match-review/templates/comprehensive_reference.html) を使う場合、`report_layout.json` に `schema: "own-team-reference-layout/v1"`、`report_data_sha256`、`bindings` を入れます。 `bindings` はテンプレートのすべての `@@KEY@@` をキーにした文字列または整数の辞書です。集計値、HTML断片、JSデータは固定した監査結果から作ります。表示用テキストは HTML エスケープし、動画・監査ファイルへの URL はローカルの成果物を参照させます。
- すでに詳細版の HTML を作成済みの場合は、相対パスで素材を参照する `report_template.html` を置けます。 `report_layout.json` と両方ある場合は参照テンプレートのバインドを使用します。どちらも自分で準備・確認したローカルの内容を指定します。

詳細版はチーム ID と映像を渡します。

```bash
tactixcore-code run own-team-match-review --team-id example-team \
  --video 'https://app.veo.co/matches/example-match-01/' > ownteam-result.json
```

CLI は `temp/artifacts/runs/own-team-match-review/` の直下にあるバンドルを検索します。試合 ID は `report_data.json` から読み取ります。同じチームと映像に複数のバンドルがある場合は、`--review-bundle DIR` で選択します。直接指定では実行時に選んだ参照テンプレート用の `report_layout.json` を使います。URL から取り込んだ動画を MP4 のパスで指定する場合は、バンドルの `source/match.mp4` と同じ実ファイルを指定します。 `source/meta.json` の `input` は `report_data.json` の `source` と一致させます。

実行後の `coverage` は `comprehensive-review` です。元の監査バンドルに対するリンクをレポートから参照するため、バンドルは同じパスに保持します。

### Playground のスキルを更新する

詳細版は実行ごとに Playground の `.agents/skills/own-team-match-review/` を確認します。

- `skills show own-team-match-review --playground PATH` はそこでの `SKILL.md` を表示します。
- `templates/comprehensive_reference.html` の変更は次回の詳細版生成から反映されます。
- `cli-contract.json` に `{"schema":"own-team-match-review-cli/v1"}` がある場合、スキルの `scripts/finalize_antigravity_review.py` を実行します。このスクリプトは `--review-bundle`、`--team-id`、`--game-id`、`--source-ref`、`--reference-template`、`--require-reference-layout`、`--run-dir` を受け取り、指定先に `index.html` と `evidence.json` を生成します。
- ローカルのスキルや CLI 契約がない環境では該当する同梱ファイルを使います。対応していない契約はエラーになります。
- 結果の `skill_revision` と `engine_entrypoint_sha256` で使用したファイルの出所とハッシュを確認できます。テンプレートの `@@KEY@@` を変更した場合はバンドルの `report_layout.json` も更新します。分析工程を変更した場合は、実行スクリプトとバンドルの作成手順に反映します。

## 4. ブラウザーで確認する

結果 JSON から `directory` と `report` を確認して、フォルダーを localhost で開きます。

```bash
out=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["directory"])' < ownteam-result.json)
python3 -m http.server 8786 --bind 127.0.0.1 --directory "$out/engine"
```

[http://127.0.0.1:8786/](http://127.0.0.1:8786/) を開きます。詳細版で動画のシークを使う場合、3Dビューワーに含まれる Range 対応のサーバーも使えます。

```bash
python3 "$out/engine/blender_3d/reconstruction/viewer/viewer_server.py" \
  --port 8786 --directory "$out/engine"
```

`engine.log` に子プロセスのログ、`engine/evidence.json` にショットやレビューの根拠情報、`tactixcore-run.json` にチーム・試合と実行の対応が記録されます。

| 症状 | 確認箇所 |
| --- | --- |
| チーム・試合・映像の不一致 | CLIのID、入力 JSON、`report_data.json` の3か所 |
| Antigravity の認証やモデルの失敗 | `agy models` と実行フォルダーの `engine/antigravity/` |
| ハッシュ不一致・ファイル欠落 | 元のバンドル内の監査ログ、クリップ、レイアウトの SHA256 |
| 3D や Tactical Lab の読み込みが止まる | localhost から開いているか、元バンドルと 3D ビューワーの依存ファイルがそろっているか |

既存の ADK 自チーム分析は `--runner adk` またはランナー指定を省いた従来の入力で実行できます。
