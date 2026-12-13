/**
 * 応募ごとに、告知・日程の確定・確定の取り消しを 1 つずつ動かす（プロセスの中だけ。Bot は 1 つしか動かさない）。
 *
 * 告知は投稿を待つ間に別の操作が割り込めるので、確認ボタンの二度押しや、告知中の日程の変更で
 * 二重に投稿したり、日付のない「告知済み」が残ったりしていた。
 * ロックの中では必ずレコードを読み直してから進める（verify/lean/LtModel.lean の Fixed で証明）。
 */
const queues = new Map<string, Promise<unknown>>();

export function withEntryLock<T>(entryId: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(entryId) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  queues.set(entryId, tail);
  // 待っているものが無くなったら片付ける（応募ごとに Map が増え続けないように）
  void tail.then(() => {
    if (queues.get(entryId) === tail) queues.delete(entryId);
  });
  return run;
}
