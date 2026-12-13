# verify/lean — Lean 4 による検証

Bot のロジックのうち、入力から出力が決まる部分を [Lean 4](https://lean-lang.org/) で書き直し、性質を証明しています。
さらに、証明したモデルと TS の実装に同じランダム入力を与え、答えが一致するかを確かめています。

## いま検証しているもの

### ボタン ID（`src/discordbot/interactions.ts`）

`buildCustomId` で組み立てた ID を `parseCustomId` で分解すると、元のキーと引数に戻るか。

`CustomId.lean` の `parse_joinWith_iff` で、元に戻るのは次のどちらかのときであり、そのときに限ることを証明しています。

- キーがコロンをちょうど 1 つ含み（`namespace:action`）、どの引数もコロンを含まない
- キーがコロンを含まない旧形式で、引数がない

この結果をもとに、`buildCustomId` は元に戻らない組み合わせを例外にしています。
引数にコロンが混ざると、押したボタンが別のハンドラに届いてしまうためです。

| ファイル | 中身 |
|---|---|
| `CustomId.lean` | モデル（`splitOn`・`joinWith`・`parse`・`build`）と定理 |
| `Main.lean` | 突き合わせ用の実行ファイル。標準入力を 1 行ずつ読んで答える |
| `customid.diff.test.ts` | TS の実装と実行ファイルに 5000 件ずつランダム入力を与えて比べる |

## 動かし方

[elan](https://github.com/leanprover/elan) で Lean を入れておきます（バージョンは `lean-toolchain` で固定）。

```bash
npm run verify:lean   # 証明のチェック（lake build）と突き合わせテスト
```

`lake build` が通れば、証明はすべて通っています。
普段の `npm test` には含めていません。
