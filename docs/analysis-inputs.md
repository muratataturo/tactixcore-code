# 分析入力と成果物

すべての入力パスは playground ルート相対または playground 内の絶対パスです。例のファイル名と ID は、コーチが対象範囲を確認した資料に置き換えます。既存エンジンが解釈する動画台帳や注記内の参照も実行前に確認します。

## 自チーム分析

```json
{
  "schema": 1,
  "skill": "soccer-ownteam",
  "team_id": "TEAM_ID",
  "game_id": "GAME_ID",
  "team_name": "自チーム名",
  "items": "path/to/items",
  "videos": "path/to/videos.json",
  "detections": "path/to/detections.json",
  "keypoints": "path/to/keypoints.json"
}
```

## 敵チーム分析

```json
{
  "schema": 1,
  "skill": "soccer-opponent",
  "team_id": "TEAM_ID",
  "game_id": "GAME_ID",
  "opponent_id": "OPPONENT_ID",
  "team_name": "自チーム名",
  "opponent": "公開されている対戦相手名",
  "competition": "公開大会名",
  "as_of": "2026-11-25",
  "formation": "4-2-3-1",
  "items": "path/to/items",
  "video_files": ["path/to/match.mp4"],
  "video_match_opponent": "分析映像で相手が対戦しているチーム",
  "video_annotated_team": "opponent",
  "video_coverage_note": "前半のみ",
  "source_registry": "path/to/public-sources.csv"
}
```

`source_registry` は任意です。注記が相手チーム視点の場合は `opponent`、対戦した別チーム視点の場合は `other` を選びます。エンジンの公開検索に使われるチーム名・大会名は公開可能な表記を選びます。

## 選手個人分析

```json
{
  "schema": 1,
  "skill": "soccer-player",
  "team_id": "TEAM_ID",
  "game_id": "GAME_ID",
  "player_id": "PLAYER_ID",
  "video_id": "VIDEO_ID",
  "video": "path/to/match.mp4",
  "comments": "path/to/v4-comments-export.json",
  "tracks_dir": "path/to/spatial/tracks",
  "confirmed_annotation_ids": ["ANNOTATION_ID"]
}
```

コメント出力にも同じ `team_id`、`game_id`、`video_id` が必要です。指定する注記は、コーチが本人の場面と確認した、人が書いた注記です。1件から12件を選びます。

## 分析前の照合

`run … --dry-run` は `soccer-analysis-plan/v1` の JSON を返します。
対象チーム、試合、指定した対戦相手や選手、入力と実行版を確認できます。
`match_id` はレポートの対象 ID、`game_ids` は根拠となる試合の一覧です。
複数試合のスカウティングでは両者が異なります。

`--expected-plan-sha256` を付けた実行では、入力を改めて読んで計画を照合し、
一致した場合だけ出力世代を確保します。確認と実行で別々に発行する `run_id` は照合から外します。

| 照合する情報 | 内容 |
| --- | --- |
| `code_version` と対象 | Code の製品版、Skill ID、対象 ID 群、指定時の runner と coverage |
| `manifest_sha256` | 入力 JSON のバイト列、自チーム映像から構成した入力、またはスカウティング用の台帳 |
| `engine_entrypoint_sha256` と `skill_revision` | 起動ファイルと、監査済み映像の場合は使用する Skill 定義やテンプレートの版 |
| `bindings_sha256` | 解決した作業ディレクトリ、エンジン、Python、引数、該当時は選手の注記や自チームの監査済み台帳・レイアウトのハッシュ |

作業領域の移動後は再確認が必要です。動画の全バイト、参照先すべての内容、Python の依存パッケージ、
モデルや実行中の変更までは固定しません。抽出場面の分析（`sampled-video`）は
`plan_sha256` が `null` となり、計画指定の実行を受け付けません。

## レポート

出力先は `temp/<分析種別>/<team>/tactixcore-code/reports/<game>_vNNN/` です。分析種別は `ownanalysis`、`enemyanalysis`、`playeranalysis` のいずれかです。完了時に HTML レポート、エンジンが生成した根拠 JSON、対象・入力・実行版を記録した `tactixcore-run.json`、保管用の `manifest.json` を残します。世代の整理は playground の storage lifecycle を使います。

### 保管中の変更を調べる

`run` の完了時に表示された `run_sha256` をレポートとは別に保管してください。
`reports verify --directory DIR --expected-run-sha256 HEX` は記録と出力の対応、対象、
ファイル名、実行記録・HTML・根拠 JSON の SHA-256 を照合します。
動画やエンジンの実行環境は不要です。完了時は `soccer-verified-report/v1` の
`status: verified` と `pinned: true` が返ります。失敗時は終了コードが 0 以外になります。

外部の照合値を省くと、保存先内部の整合性のみを検査し `pinned: false` を返します。
出力一式をまとめて差し替えた場合の検出には、別に保管した照合値が必要です。
発行者の身元や戦術解釈の正しさは保証しません。リンクや空ファイルは検証できません。
旧版で作った記録は `LEGACY_REPORT_MISSING_DIGESTS` として扱い、そのまま残します。

## 改善候補の観察入力

確認した結果を、問題の種類、Skill ID、32桁の trace ID で渡します。下記は形式例です。

```json
[
  {
    "kind": "missing_evidence",
    "skill_id": "soccer-ownteam",
    "trace_id": "0123456789abcdef0123456789abcdef",
    "reviewed": true
  }
]
```

種類は `missing_evidence`、`opponent_scope_mismatch`、`player_unconfirmed`、`stale_source`、`inaccessible_source`、`unsupported_evidence_review` です。最後の種類では `skill_id` を `null` にします。繰り返しの判定には異なる trace ID を使い、同一トレースの重複を数えません。候補は playground の `.local/autonomy/tactixcore-code-candidates/` へ保存します。


## 改善候補の受け渡し

`capabilities` は `soccer-harness-capabilities/v1` の JSON を返します。
`version` は CLI の製品版です。受け手は `provides` に
`soccer-skill-candidate/v1` があるか確認します。製品の版番号を比較する必要はありません。

`improve export --candidate ID` は `scan` の 64 桁の小文字 16 進 ID を使います。
出力は次の項目に限定します。

| 項目 | 内容 |
| --- | --- |
| `schema` / `status` | `soccer-skill-candidate/v1` / `pending_independent_evaluation` |
| `candidate_id` | 所見、重複を除いた trace ID 群、基準版から導いた照合用の ID |
| `kind` / `skill` / `mode` | 所見と対象 Skill。新規の `soccer-evidence-review` は `new`、既存は `update` |
| `baseline_sha256` / `skill_sha256` | 現在の組み込み版と提案版の SHA-256。新規の基準版は `null` |
| `evidence_count` | 確認済みの異なる trace ID の数（3〜500） |

保存済みの候補から提案を再構成し、インストール済みの Skill と照合します。
この照合は署名や独立評価の代わりにはなりません。候補・ID は私有の作業領域で扱ってください。
基準版が変わったときは元の観察を再確認してから再スキャンし、新しい ID を使います。
同じ ID のファイルが壊れていると `scan` も停止します。内容を確認して作業領域の別の場所に退避し、
確認済みの観察から再作成してください。既存のファイルは上書きしません。
終了コードは成功が 0、ファイルや照合の失敗が 1、引数の誤りが 2 です。

## Vertex AI の映像レポート

### 新しい映像を分析する

Python 環境は `TACTIXCORE_VERTEX_PYTHON`（`~/` で始まるパスにも対応）、プロファイル配下の `vertex-venv`、各分析用の仮想環境、`python3` の順に探します。新規分析には動画処理用の FFmpeg と ffprobe、Vertex AI の SDK と認証、プロジェクトの指定が必要です。`--allow-vertex-media` は選択した映像の送信を許可します。外部での処理には費用が発生することがあります。

```bash
tactixcore-code run own-team-match-review --runner vertex \
  --playground . --team-id blue --game match-01 --team-name 青FC \
  --own-kit 青のシャツ --opponent-name 赤FC --opponent-kit 赤のシャツ \
  --video ./match.mp4 --max-clips 12 --allow-vertex-media
```

対戦相手の分析は `opponent-scouting-gameplan` を選び、`--opponent red` を指定します。異なる映像を最大3件まで `--video` で繰り返し指定できます。通常の切り出しでは全体の上限（既定12本、4〜40本）を各映像に分け、時刻に「映像1」などを付けます。暗転や短い動画では上限に届かないことがあります。`--clips-spec`、`--clips-dir`、`--match-video` で区間を指定する場合は1映像に絞ってください。区間指定がある場合は、指定外の場面を補って上限を埋めることはありません。

### レポートの読み方

自チームと対戦相手の「ホーム」では、4つの指標と要約の下に、所見と注目映像を並べます。自チームは強み・課題・次戦への提案、相手は警戒するプレー・狙いどころ・試合前の確認事項が起点です。スタッツの左は自チーム、右は相手です。GKセーブはシュートを防いだ側に数えます。

- 「ホーム」の時刻は元映像でのクリップ開始位置です。観察時間は同一映像内の重複を除きます。映像と観察記録が1対1で対応するかを確認し、参照の重複や不足を `evidence.json` の `report_quality` に記録します。
- 試合中のシュートは1場面につき代表の1本までです。チーム、結果、得点判定に矛盾がなく、確信度が中以上のものを集計します。PK戦のキックは別に表示します。位置を右向きの攻撃に統一できた場合だけ概略図と距離・角度による参考xGを示します。試合全体の集計や実測値ではありません。
- 「キック +秒」とある写真は、集計したキックの判定時刻に近いフレームを確認できた場合だけ表示します。写真を押すとその直前から再生して止まります。注釈の時刻とは異なる場合があります。判定時刻を確認できない場合は通常のサムネイルを使います。
- 試合前や休憩、判別できない場面、再開前の準備だけの映像は参考として扱います。旧版では場面名や観察文から区分を推定するため、映像で確認してください。所見の根拠を照合できない場合は「要確認」と表示します。
- 「ホーム」の「映像で振り返る」は、根拠と対応する練習テーマを順に開きます。最初の根拠映像で注釈の少し前から再生し、注釈で止まります。確認できたシュートやPK戦のキックが先にある場合はその直前も含めます。注釈がない場合は確認済みのキックで停止し、どちらもなければ通常再生します。画面の「+秒」はクリップの開始からの経過時間です。
- 次戦の練習は、映像・メニュー・成功条件が揃った項目を印刷用HTMLに保存できます。設定した目標と実施後の結果を区別し、練習後に記録欄に記入してください。
- 「図解シート」は、上の練習のうち最初の根拠映像から注釈時点の写真を取得できた項目を対象にします。標準の3D生成時に Python の OpenCV を使います。写真を確認できなければ、別の時刻の画像に注釈を重ねず、図解の対象から外します。図解シートを共有する際は写真の扱いに注意してください。
- 自チームのピッチ図は観察できた役割を選ぶための概略図です。破線は同じ根拠映像を参照する役割を結びます。パスの軌跡やフォーメーションは推定しません。位置別の評価には根拠映像が必要です。攻守連動の配置図は映像に注釈がある場合のみ表示します。
- 「動画編集」の書き込みは画面内だけに保持します。「指示を保存」は追加した図形と時刻、コメント、映像セットの照合値をJSONに書き出します。映像は含みません。読み込めるのは同じ映像セットの指示（4 MB以内、最大1,024件）です。同じ時刻の既存の記録を優先します。元の映像と注釈は変更しません。
- 2本以上の映像があれば「動画編集」の「2画面で比較する」で同時再生できます。練習項目の「並べて比較」からはその項目の先頭2本を開けます。両方に注釈があればそれぞれの注釈時刻で止まります。両方にシュートの時刻があれば、そこに揃えることもできます。短い方が終わると両方とも停止します。
- 「3D・Lab」では選手の肩越しを含む6つの視点から配置を確認できます。自動生成する3Dは映像の注釈をもとにした練習用の仮配置です。注釈がない場面では練習用の初期配置を使います。選手やボールを追跡した位置情報は含みません。映像で番号を選ぶと、同じスペースに注目したまま3D・Labへ移動できます。Labの面積比はボールを除き、仮配置から計算します。変更後は「変更案を3Dで見る」で「初期配置」と「Labの変更案」を切り替えられます。
- 選手・コーチのレポートでは確認した映像から動画編集スタジオに移動できます。選手本人を識別できなかった場合は個人の強みや改善点を保留します。

### 元の映像や認証なしで新版を作成する

```bash
tactixcore-code run own-team-match-review --runner vertex \
  --playground . --team-id blue --game match-01 --team-name 青FC \
  --own-kit 青のシャツ --opponent-name 赤FC --opponent-kit 赤のシャツ \
  --rerender-from temp/artifacts/runs/own-team-match-review/RUN/engine/report_data.json
```

`RUN` を保存済みの実行フォルダ名に置き換え、元のチームと試合を指定してください。`report_data.json` と同じフォルダの `vertex_audit.json`、`clips/`、`thumbs/`、存在する場合は `initial_annotations.json` を使います。注釈は `--seeded-annos-json` で別のファイルに差し替えられます。映像のハッシュが監査記録と一致しないときは停止します。監査記録がない途中結果には、元のローカル動画と同じ抽出条件が必要です。クリップIDと開始時刻をすべて照合します。

ADEでは、照合済みの自チーム・対戦相手の映像レポートで「保存データで新版を作成」を選べます。旧版には監査ファイルや注釈、サムネイルの保存時ハッシュがない場合があります。由来が確認できる保存データを使ってください。書き直すのは表示と集計です。映像の再解析や、記録にない戦術評価の追加は行いません。

標準の自チーム・対戦相手レポートで、外部3Dバンドルを使わず新版を作った場合は、ADEの「映像付きZIPを保存」を利用できます。閲覧用のHTML・映像・サムネイル・生成済みの3D・Labや図解シートを照合して保存します。再生成に必要なJSONは元の実行フォルダに残ります。

ZIPを展開して `index.html` を開くと、ホームに「レポートを印刷」が表示されます。印刷時はA4を指定し、ブラウザのヘッダーとフッターをオフにしてください。写真の読み込みを待ってから、選択中のタブやフィルターに関係なく、所見、評価、練習案、映像一覧などを印刷します。図の色を再現するには背景のグラフィックを有効にします。

### 独自テンプレートを移行する

Vertex AI の自チーム・対戦相手のレポートでは、同梱の `runtime/vertex-review/templates/team_report.html` を使います。独自レイアウトを使う場合はこれを `.agents/skills/<skill>/templates/vertex_team_report.html` にコピーし、`@@TITLE@@` などの置換箇所と映像操作の要素IDを残してください。`<skill>` は `own-team-match-review` または `opponent-scouting-gameplan` です。既存の独自テンプレートには新しい映像操作や配色が自動で追加されないため、新版のHTMLをもとに変更を適用してください。動画編集に必要な `@@STUDIO_CSS@@` と `@@STUDIO_JS@@` を残します。`video_studio.html`、`video_studio.css`、`video_studio.js` は出力時にレポートへ埋め込まれます。映像プレーヤーには `@@MATCH_VIEWER_HTML@@`、`@@MATCH_VIEWER_CSS@@`、`@@MATCH_VIEWER_JS@@`、`@@FRAME_INK@@`、`@@MEETING@@` を残してください。印刷スタイルには `@@MATCH_PRINT_CSS@@` を残します。標準の3DとLabには同じフォルダの `spatial_viewer.html` と `tactical_lab.html` を使い、分析計画でファイルの内容を照合します。テンプレートを変更したら計画を確認し直します。

従来の `comprehensive_reference.html` と `scouting_report_template.html` はVertex AIの抽出映像には自動適用しません。Antigravity や既存の詳細版の実行方法は従来どおりです。

## Antigravity の自チーム映像レビュー

詳細版は `run own-team-match-review --team-id TEAM_ID --video SOURCE` で対象の監査済み素材を引き当て、試合 ID を読み取ります。素材の作成手順は [利用ガイド](own-team-antigravity.md) にあります。サンプルレビューは次のコマンドで試合 ID を発行します。

```bash
tactixcore-code run soccer-ownteam --team-id my-team \
  --video "path/to/match.mp4" --sample --allow-antigravity-media
```

従来の `--runner antigravity --team my-team --game match-01 --input FILE` も使えます。入力 JSON は、チーム・試合 ID や映像の場所を渡す設定ファイルです。

```json
{
  "schema": 1,
  "skill": "soccer-ownteam",
  "team_id": "my-team",
  "game_id": "match-01",
  "team_name": "自チーム",
  "own_kit": "白シャツ・青パンツ",
  "video": "path/to/match.mp4",
  "allow_antigravity_media": true
}
```

`video` は Playground または Studio キャッシュ内の MP4、Veo または YouTube の HTTPS URL です。
Antigravity に送信できる素材でのみ `allow_antigravity_media` を設定します。Google Antigravity に場面の静止画、自チーム識別情報、元映像の時刻が送られます。
実行にはログイン済みの `agy`、Python 3.11 以上、FFmpeg が必要です。YouTube URL には `yt-dlp` も使用します。

CLI 結果の `directory` と `report` を結合したパスがローカル HTML です。サンプリング場面の戦術所見、練習課題、1.0倍速の証拠クリップを表示します。詳細版のショット監査、選手評価、3Dと Tactical Lab は Playground のスキル手順を参照してください。


詳細版は同じ入力に `review_bundle` を追加します。指定するのは Playground の
`temp/artifacts/runs/own-team-match-review/` 配下に作成した、対象試合の監査済みバンドルです。
CLI は Antigravity の証跡、24本の元映像クリップ、12場面の3Dと Tactical Lab を照合し、
新しいローカルレポートを生成します。バンドルの構成と表示手順は [Antigravity 自チーム分析ガイド](own-team-antigravity.md) を参照してください。
