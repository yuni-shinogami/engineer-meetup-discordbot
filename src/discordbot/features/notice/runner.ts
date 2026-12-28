import { Client, TextChannel } from 'discord.js';
import { config } from '../../config';
import { atOf, waitingTargets, whenLabel } from './notice';
import { postNotice } from './post';
import { noticeStore } from './store';
import { Notice, NoticeTarget } from './types';
import { noticeView } from './view';

/*
 * 予約した告知を、時刻になったら出す。Bot が起動したら見回りを始める（feature.ts の onReady）。
 */

const TICK_MS = 20 * 1000;
/** 時刻をこれより大きく過ぎていたら、自動では出さずに運営に聞く（Bot が止まっていた間の告知を、後から突然出さないため）。 */
export const GRACE_MS = 10 * 60 * 1000;

/** 結果を、告知を登録したチャンネル（取れなければ運営チャンネル）に知らせる。知らせに失敗しても投稿は取り消せないので、ログに残すだけにする。 */
async function report(client: Client, notice: Notice, heading: string, lines: string[] = []): Promise<void> {
  try {
    const channelId = notice.channelId || config.operationsChannelId;
    const channel = await client.channels.fetch(channelId) as TextChannel | null;
    const view = noticeView(notice);
    await channel?.send({ ...view, content: [heading, ...lines, '', view.content].join('\n') });
  } catch (error) {
    console.error(`予約した告知の結果を知らせられませんでした (${notice.id}):`, error);
  }
}

/** 出し先に「出していない」という控えを付ける。控えのある出し先は、自動では出さない。 */
function withError(notice: Notice, targets: readonly NoticeTarget[], error: string): Notice['results'] {
  return { ...notice.results, ...Object.fromEntries(targets.map(target => [target, { ref: null, postedAt: null, error }])) };
}

/** まだ時刻を待っている出し先があれば、いつ出すかの 1 行。 */
function restLines(notice: Notice): string[] {
  return notice.status === 'scheduled' ? [`🕒 残りは予定どおりに出します: ${whenLabel(notice, waitingTargets(notice))}`] : [];
}

/** 時刻を大きく過ぎていた出し先を、出さずに「過ぎた」と知らせる。 */
async function skipLateTargets(client: Client, notice: Notice, late: NoticeTarget[]): Promise<void> {
  const when = whenLabel(notice, late);
  const results = withError(notice, late, '時刻を過ぎていたので、出していません');
  const waiting = waitingTargets({ ...notice, results }).length > 0;
  const missed = noticeStore.update(notice.id, {
    results,
    status: waiting ? 'scheduled' : late.length === notice.targets.length ? 'missed' : 'failed',
  });
  const button = waiting ? '出せなかった出し先を今すぐ出す' : '残りを今すぐ出す';
  await report(client, missed, `⏰ 予約した告知の時刻（${when}）を過ぎていたので、出していません。出すときは「${button}」を押してください。`);
}

/**
 * 時刻になった告知を、時刻になった出し先に出して、結果を知らせる。時刻を大きく過ぎていた出し先には出さずに「過ぎた」と知らせる。
 * 出した・知らせた告知の数を返す。
 */
export async function runDueNotices(client: Client, now: Date = new Date()): Promise<number> {
  let handled = 0;
  for (const notice of noticeStore.list()) {
    // 下書きは予約していないので、日時を過ぎても出さない
    if (notice.status !== 'scheduled' || !notice.at) continue;
    const lateness = (target: NoticeTarget) => now.getTime() - new Date(atOf(notice, target)!).getTime();
    const due = waitingTargets(notice).filter(target => lateness(target) >= 0);
    if (due.length === 0) continue;
    handled++;
    const late = due.filter(target => lateness(target) > GRACE_MS);
    const onTime = due.filter(target => !late.includes(target));
    if (late.length > 0) await skipLateTargets(client, notice, late);
    if (onTime.length === 0) continue;
    const result = await postNotice(client, notice.id, onTime);
    if (!result) continue;
    const ok = result.notice.status !== 'failed' && onTime.every(target => result.notice.results[target]?.ref);
    await report(
      client,
      result.notice,
      ok ? '✅ 予約した告知を出しました。' : '⚠️ 予約した告知で、出せなかった出し先があります。',
      [...result.lines, ...restLines(result.notice)],
    );
  }
  return handled;
}

/**
 * 投稿の途中で Bot が止まった告知を知らせる。
 * 途中だった出し先には出ているかもしれないので、自動では出し直さない。まだ時刻の来ていない出し先は、予定どおりに出す。
 */
export async function recoverInterruptedNotices(client: Client, now: Date = new Date()): Promise<number> {
  const interrupted = noticeStore.list().filter(notice => notice.status === 'posting');
  for (const notice of interrupted) {
    const unsure = waitingTargets(notice).filter(target => new Date(atOf(notice, target) ?? 0).getTime() <= now.getTime());
    const results = withError(notice, unsure, '投稿の途中で Bot が止まりました（出ているかもしれません）');
    const waiting = waitingTargets({ ...notice, results }).length > 0;
    const recovered = noticeStore.update(notice.id, { results, status: waiting ? 'scheduled' : 'failed' });
    const button = waiting ? '出せなかった出し先を今すぐ出す' : '残りを今すぐ出す';
    await report(
      client,
      recovered,
      `⚠️ 予約した告知の投稿の途中で Bot が止まりました。控えのない出し先にも出ているかもしれないので、出し先を確かめてから「${button}」を押してください。`,
      restLines(recovered),
    );
  }
  return interrupted.length;
}

/** 起動したら、途中で止まった告知を知らせてから、見回りを始める。 */
export async function startNoticeRunner(client: Client): Promise<void> {
  await recoverInterruptedNotices(client);
  let running = false;
  const tick = async () => {
    // 投稿に時間がかかっている間は、次の見回りを重ねない
    if (running) return;
    running = true;
    try {
      await runDueNotices(client);
    } catch (error) {
      console.error('予約した告知の見回りに失敗しました:', error);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), TICK_MS).unref();
  console.log('Notice runner is active.');
}
