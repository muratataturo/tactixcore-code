---
name: soccer-ownteam
description: 選択した自チームの試合を分析し、代表シーンと練習課題を根拠つきで振り返る。
---

チームと試合を確認し、コーチが選んだ注記・動画台帳・検出・キーポイントを使う。根拠がない区間をプレーの評価に含めない。比較には場面時刻と分母を添える。再現したい行動と次の練習課題を絞る。実行は `tactixcore-code run soccer-ownteam`。

MP4 パス・Veo URL・YouTube URL から、Playground にある `own-team-match-review` の監査済みバンドルを照合して9タブの詳細レポートを組み立てる。

```bash
tactixcore-code run own-team-match-review --team-id TEAM_ID --video "VIDEO_PATH_OR_URL"
```

バンドルの作成は Playground の `.agents/skills/own-team-match-review/SKILL.md` に従う。サンプルレビューを開始する場合は次を使う。

```bash
tactixcore-code run soccer-ownteam --team-id TEAM_ID \
  --video "VIDEO_PATH_OR_URL" --sample --allow-antigravity-media
```

試合 ID は自動で発行する。自チームの識別に必要なら `--own-kit` にユニフォームや攻撃方向を指定する。
Google Antigravity への静止画送信が許可された映像を使う。実行手順とレビューの範囲は
Playground の `.agents/skills/own-team-match-review/SKILL.md` にある。

詳細版の監査済み素材がそろっている場合は、入力 JSON の `review_bundle` に試合のバンドルを指定する。詳細版はローカルで素材を照合・組み立てする。インストールと入力契約は `docs/own-team-antigravity.md` を参照する。
