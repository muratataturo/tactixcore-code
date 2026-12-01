---
name: own-team-match-review
description: 自チームの試合を根拠付きで振り返り、監査済み素材から自チーム分析用の9タブレポートを作成する。
---

チーム ID と映像を指定して、対象試合の詳細レポートを作成する。

```bash
tactixcore-code run own-team-match-review --team-id TEAM_ID --video "VIDEO_PATH_OR_URL"
```

Playground の `.agents/skills/own-team-match-review/SKILL.md` に従って試合を分析する。試合固有の24本の等倍速根拠クリップ、ショット監査と指標、11ポジションの評価、4段階の成長シート、攻守連動、Blender による12場面の復元と Tactical Lab を用意する。スキルの参照テンプレート用の `report_layout.json` に評価と根拠を対応付ける。他試合の戦術所見や数値を流用しない。

CLI はチームと元映像の一致を確認し、監査済み素材から自チーム分析の9タブをローカルに組み立てる。作成済みのバンドルが複数ある場合は `--review-bundle DIR` で選択する。抽出した場面を先に確認するには `--sample --allow-antigravity-media` を指定する。Playground にある参照テンプレートと、CLI 契約が登録されたスキルの実行スクリプトを優先する。利用手順は `docs/own-team-antigravity.md` を参照する。
