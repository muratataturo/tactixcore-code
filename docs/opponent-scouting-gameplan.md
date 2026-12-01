# 敵チーム分析を TactixCore Code から生成する

Playground の `.agents/skills/opponent-scouting-gameplan/SKILL.md` に従って、対戦相手の1〜3試合の監査素材と v4 レポートを準備します。CLI は素材を照合して、攻守パターン、布陣、注目選手、セットプレー、シュート分布、試合プラン、3Dと Tactical Lab、動画コーチングを含む9タブをローカルに生成します。

## 監査済みバンドルを登録する

`temp/artifacts/runs/opponent-scouting-gameplan/` の直下に試合のフォルダーを置きます。試合ごとの監査 JSON、`clips_manifest.json`、`scouting_metrics.json`、クリップとサムネイル、3Dビューア、Tactical Lab を揃えます。監査 JSON の `match_id` には対応する試合 ID が必要です。視覚的に確認を終えた v4 HTML を `--html` に渡します。

```bash
python3 .agents/skills/opponent-scouting-gameplan/scripts/prepare_scouting_bundle.py \
  --bundle temp/artifacts/runs/opponent-scouting-gameplan/scouting-01 \
  --html temp/artifacts/runs/opponent-scouting-gameplan/scouting-01/index.html \
  --team-id my-team --opponent-id rival --game-id scouting-01 \
  --match match-a "$PWD/videos/match-a.mp4" audit/match-a_findings.json \
  --match match-b 'https://app.veo.co/matches/match-b/' audit/match-b_findings.json
```

`--match` は試合 ID、映像、バンドル内の監査 JSON の相対パスの順に指定します。登録により `scouting_layout.json` と `scouting_bundle.json` を生成し、監査、クリップ、集計、主要な 3D・Tactical Lab ファイルをハッシュで結びます。

## CLI で生成してブラウザーで見る

```bash
tactixcore-code run opponent-scouting-gameplan --team-id my-team --opponent rival \
  --video "$PWD/videos/match-a.mp4" --video 'https://app.veo.co/matches/match-b/' > scouting-result.json
```

MP4、Veo、YouTube のいずれかを登録時と同じ映像で指定します。複数試合では `--video` を繰り返します。検索は順序を問わず、チーム、対戦相手、登録済みの映像の集合が一致するバンドルを選びます。複数のバンドルが該当する場合は `--review-bundle DIR` で指定できます。未分析の試合は先にスキルの監査と復元を実施してください。

```bash
out=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["directory"])' < scouting-result.json)
python3 -m http.server 8799 --bind 127.0.0.1 --directory "$out/engine"
```

ブラウザーで [http://127.0.0.1:8799/](http://127.0.0.1:8799/) を開きます。出力は元の監査済み素材を参照するため、バンドルを同じ場所に保持します。結果の `game_ids`、`evidence`、`skill_revision` から対象試合、生成根拠、テンプレートの出所を確認できます。

## スキルを更新する

CLI は実行ごとに Playground の `.agents/skills/opponent-scouting-gameplan` を確認します。`templates/scouting_cli_template.html` があれば優先します。 `cli-contract.json` に `{"schema":"opponent-scouting-gameplan-cli/v1"}` がある場合はローカルの `scripts/finalize_scouting_report.py` を使います。対応ファイルがない場合は同梱版を使用します。テンプレートの差し込み項目を変更した場合は、監査済みバンドルの差し込みデータも合わせて更新します。

```bash
tactixcore-code skills show opponent-scouting-gameplan --playground "$PWD"
```
