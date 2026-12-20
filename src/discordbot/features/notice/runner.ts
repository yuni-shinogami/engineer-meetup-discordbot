import { Client, TextChannel } from 'discord.js';
import { config } from '../../config';
import { formatWhen } from './notice';
import { postNotice } from './post';
import { noticeStore } from './store';
import { Notice } from './types';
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

/**
 * 時刻になった告知を出して、結果を知らせる。時刻を大きく過ぎていた告知は出さずに「過ぎた」と知らせる。
 * 出した・知らせた告知の数を返す。
 */
export async function runDueNotices(client: Client, now: Date = new Date()): Promise<number> {
  let handled = 0;
  for (const notice of noticeStore.list()) {
    // 下書きは予約していないので、日時を過ぎても出さない
    if (notice.status !== 'scheduled' || !notice.at) continue;
    const late = now.getTime() - new Date(notice.at).getTime();
    if (late < 0) continue;
    handled++;
    if (late > GRACE_MS) {
      const missed = noticeStore.update(notice.id, { status: 'missed' });
      await report(client, missed, `⏰ 予約した告知の時刻（${formatWhen(new Date(notice.at))}）を過ぎていたので、出していません。出すときは「残りを今すぐ出す」を押してください。`);
      continue;
    }
    const result = await postNotice(client, notice.id);
    if (!result) continue;
    await report(
      client,
      result.notice,
      result.notice.status === 'done' ? '✅ 予約した告知を出しました。' : '⚠️ 予約した告知で、出せなかった出し先があります。',
      result.lines,
    );
  }
  return handled;
}

/**
 * 投稿の途中で Bot が止まった告知を「出せなかった出し先がある」にして知らせる。
 * 途中だった出し先には出ているかもしれないので、自動では出し直さない。
 */
export async function recoverInterruptedNotices(client: Client): Promise<number> {
  const interrupted = noticeStore.list().filter(notice => notice.status === 'posting');
  for (const notice of interrupted) {
    const failed = noticeStore.update(notice.id, { status: 'failed' });
    await report(
      client,
      failed,
      '⚠️ 予約した告知の投稿の途中で Bot が止まりました。控えのない出し先にも出ているかもしれないので、出し先を確かめてから「残りを今すぐ出す」を押してください。',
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
