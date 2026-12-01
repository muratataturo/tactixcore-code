# Antigravity CLI による自チーム分析

TactixCore Code 0.7.0 には、MP4・Veo・YouTube から始める映像レビューと、監査済みの素材から組み立てる詳細版があります。どちらも `run soccer-ownteam --runner antigravity` で実行します。詳細版を選ぶには入力 JSON に `review_bundle` を追加します。

| 入力 | 実行する処理 | 成果物 |
| --- | --- | --- |
| 映像と自チームの識別情報 | 動画を取り込み、抽出した画像を Antigravity CLI の Gemini 4 Neon Low で分析 | 戦術所見、練習課題、最大24本の時刻付きクリップ |
| 監査済みの `review_bundle` | チーム・試合・映像の一致、クリップと監査ログのハッシュ、3Dと Tactical Lab の場面 ID を照合して HTML を生成 | 参照レイアウトの9タブ、24クリップ、xG・xA・監査ログ、11ポジション、成長シート、攻守連動、12場面の3Dと Tactical Lab |

詳細版の前工程は Playground の自チーム試合レビュー手順で実行します。映像解析とショットの監査、ロールモデル調査、Blender 復元、Tactical Lab 用データ生成、レポートの内容作成が必要です。詳細版の CLI 実行は準備済みデータを検証・組み立てする工程です。

## 1. インストールと準備

Node.js 22.19.0 以上、Python 3.11 以上、データを置く Playground ディレクトリを用意します。Antigravity ランナーの Python スクリプトと HTML テンプレートは npm パッケージに含まれます。

```bash
npm install -g 'github:muratataturo/tactixcore-code#v0.7.0'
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

モデル一覧に `gemini-4-neon-low` が表示されることを確認します。映像レビューで Google Antigravity に送られる入力は抽出した静止画、元映像での時刻、自チームの識別情報です。送信権限を確認した素材でのみ `allow_antigravity_media` を `true` に設定します。準備済み詳細版の組み立てはローカルで完結します。

## 2. 映像からレビューを作成する

Playground 内に `ownteam-antigravity.json` を作成し、以下の ID、チームの識別情報、映像パスを実データに置き換えます。MP4 は Playground または Studio キャッシュの許可範囲内に配置します。Veo や YouTube を使う場合は `video` に HTTPS の試合・動画 URL を入れます。

```json
{
  "schema": 1,
  "skill": "soccer-ownteam",
  "team_id": "example-team",
  "game_id": "example-match-01",
  "team_name": "自チーム名",
  "own_kit": "自チームは紫のシャツ。相手はオレンジ。",
  "video": "videos/example-match-01.mp4",
  "allow_antigravity_media": true
}
```

```bash
tactixcore-code run soccer-ownteam --runner antigravity \
  --team example-team --game example-match-01 \
  --input ownteam-antigravity.json --dry-run

tactixcore-code run soccer-ownteam --runner antigravity \
  --team example-team --game example-match-01 \
  --input ownteam-antigravity.json > ownteam-result.json
```

`--dry-run` では入力とスコープを確認します。実行後の `coverage` は `sampled-video` です。レビューは抽出した場面に限られるため、試合全体のイベント件数には使えません。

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

次の内容で Playground 内に `ownteam-full.json` を作成します。

```json
{
  "schema": 1,
  "skill": "soccer-ownteam",
  "team_id": "example-team",
  "game_id": "example-match-01",
  "video": "https://app.veo.co/matches/example-match-01/",
  "review_bundle": "temp/artifacts/runs/own-team-match-review/example-match-01"
}
```

`review_bundle` は Playground ルート相対パスまたは同じ配下の絶対パスを指定できます。

```bash
tactixcore-code run soccer-ownteam --runner antigravity \
  --team example-team --game example-match-01 \
  --input ownteam-full.json --dry-run

tactixcore-code run soccer-ownteam --runner antigravity \
  --team example-team --game example-match-01 \
  --input ownteam-full.json > ownteam-result.json
```

実行後の `coverage` は `comprehensive-review` です。元の監査バンドルに対するリンクをレポートから参照するため、バンドルは同じパスに保持します。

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
