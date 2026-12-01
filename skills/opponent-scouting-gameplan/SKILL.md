---
name: opponent-scouting-gameplan
description: 1〜3試合の監査済み映像から、根拠つきの敵チーム分析と試合プランを9タブで表示する。
---

Playground の `.agents/skills/opponent-scouting-gameplan/SKILL.md` の手順で試合を分析する。試合ごとの得点監査、時刻付きクリップ、攻守パターン、布陣と注目選手、セットプレー、シュート分布、3D 復元、Tactical Lab の根拠を揃える。試合固有の内容を監査済みバンドルとして登録する。

```bash
tactixcore-code run opponent-scouting-gameplan --team-id TEAM_ID --opponent OPPONENT_ID \
  --video "MATCH_1" --video "MATCH_2"
```

CLI はチーム、対戦相手、1〜3試合分の映像が一致するバンドルを探し、Playground の現在のスキルとテンプレートを優先してレポートを組み立てる。登録と確認の手順は `docs/opponent-scouting-gameplan.md` を参照する。
