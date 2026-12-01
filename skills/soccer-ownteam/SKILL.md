---
name: soccer-ownteam
description: 選択した自チームの試合を分析し、代表シーンと練習課題を根拠つきで振り返る。
---

チームと試合を確認し、コーチが選んだ注記・動画台帳・検出・キーポイントを使う。根拠がない区間をプレーの評価に含めない。比較には場面時刻と分母を添える。再現したい行動と次の練習課題を絞る。実行は `tactixcore-code run soccer-ownteam`。

Playground の試合動画から始める場合は `tactixcore-code run soccer-ownteam --runner antigravity` を選ぶ。
入力は `schema: 1`、`skill: "soccer-ownteam"`、`team_id`、`game_id`、`team_name`、
`video`、`own_kit`、`allow_antigravity_media: true` を含む JSON。
Google Antigravity への静止画送信が許可された映像を指定する。実行手順とサンプルレビューの範囲は
Playground の `.agents/skills/own-team-match-review/SKILL.md` にある。

詳細版の監査済み素材がそろっている場合は、入力 JSON の `review_bundle` に試合のバンドルを指定する。詳細版はローカルで素材を照合・組み立てする。インストールと入力契約は `docs/own-team-antigravity.md` を参照する。
