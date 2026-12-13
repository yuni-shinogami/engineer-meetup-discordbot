# verify/lean — Lean 4 による検証

Bot のロジックのうち、入力から出力が決まる部分を [Lean 4](https://lean-lang.org/) で書き直し、性質を証明しています。
さらに、証明したモデルと TS の実装に同じランダム入力を与え、答えが一致するかを確かめています。

## いま検証しているもの

| ファイル | 対象 | 証明したこと・分かったこと |
|---|---|---|
| `CustomId.lean` | ボタン ID（`interactions.ts`） | 組み立てて分解すると元に戻るのは、キーが `namespace:action` で引数にコロンがないとき（または引数なしの旧形式）に限る |
| `InstanceName.lean` | `instanceNameOf`（`vrc-launcher.ts`） | 取り出したインスタンス名はコロンを含まないので、location を渡すボタンの ID はどれも元に戻る |
| `LtModel.lean` | LT の枠・状態・告知（`features/lt/`） | 下の「LT の告知」を参照 |
| `XAnnounce.lean` | X の告知文（`announce-text.ts`） | タイトル以外が 276 以下ならどんなタイトルでも 280 に収まる。削るのはタイトルの末尾だけ |
| `Match.lean` | `/match` のおすすめ（`features/match/`） | 自分自身・同じ VRChat アカウントの人は薦めない。同じ人を 2 回薦めない。`count` 人以下で、似ている順 |
| `Schedule.lean` | 日程を確定するときの候補日（`lt-schedule.ts`） | 24 件以下で重複なし。希望日と候補日が合わせて 23 件以下なら、確定済みの日は必ず入る |

### LT の告知

`announceLt` は、最初に読んだレコードをもとに媒体ごとに `await` で投稿し、最後にまとめて書き戻します。
モデルでは告知を「開始」「1 媒体の投稿」「書き戻し」に分け、間にほかの操作が割り込めるようにしています。

- どんな順で割り込まれても、同じ開催日の枠は `LT_SLOTS_PER_DAY` を超えない（`slots_le`）
- `done`・`cancelled` にはならない。`scheduledStatus` の `cancelled` の場合分けは使われていない（`never_done_or_cancelled`）
- 次の手順では困ったことが起きる（`decide` で確かめた具体例）
  - 確認ボタンを 2 回押すと、X に 2 回投稿する（`double_click_posts_twice`）
  - 投稿中に日程を取り消すと、日付のない「告知済み」が残る（`unschedule_during_post`）
  - 「告知する」と確認ボタンの間に日程を取り消すと、日付のない告知が出る（`confirm_after_unschedule`）
  - 告知した後に日程を変えると、新しい日付では出し直せない（`reschedule_after_announce`）
- `Fixed` は直した後のコード（`features/lt/entry-lock.ts`）のモデル。応募ごとに告知・日程の確定・取り消しを 1 つずつにし、
  告知は順番が来たらレコードを読み直して開催日を確かめ、書き戻すときも今のレコードに足す。
  日付を変えたら投稿済みの記録を消して出し直す。これなら、どんな順で割り込まれても
  - 同じ日付のうちは、同じ媒体に 2 回は投稿しない（`post_at_most_once`）
  - 投稿済みの媒体には、今の開催日の告知が出ている（`posted_is_current`）
  - 「受付中」以外の応募には必ず開催日があり（`has_date_unless_applied`）、「告知済み」なら何かが投稿されている（`announced_has_posts`）
  - 告知した後に日付を変えると、新しい日付で出し直せる（`reschedule_then_reannounce`）

## 突き合わせ

| テスト | 中身 |
|---|---|
| `customid.diff.test.ts` | `parseCustomId`・`buildCustomId` |
| `models.diff.test.ts` | `instanceNameOf`・`buildXAnnounceText` |

`Main.lean` が実行ファイルで、標準入力を 1 行ずつ読んで答えます。
`buildXAnnounceText` には、名前やタイトルの `$&` などが特別な意味になるバグがありました。
モデルを書くために `replace` の仕様を確かめていて気づき、突き合わせで、ほかに食い違いがないこと（絵文字を含む入力でも一致すること）を確かめました（直してあります）。

## 動かし方

[elan](https://github.com/leanprover/elan) で Lean を入れておきます（バージョンは `lean-toolchain` で固定）。

```bash
npm run verify:lean   # 証明のチェック（lake build）と突き合わせテスト
```

`lake build` が通れば、証明はすべて通っています。
普段の `npm test` には含めていません。
