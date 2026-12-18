# 変更履歴

製品の版は `--version`、他のツールとやり取りできる形式は `capabilities` で確認します。
出力契約には製品版とは別に `/v1` などの形式番号を付けます。新しい項目や形式が増えても、
必要な形式の提供が続いている間は、対応する機能を利用できます。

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
