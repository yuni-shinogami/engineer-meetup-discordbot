import fs from 'fs';
import { AttachmentBuilder, Client, TextChannel } from 'discord.js';
import { postLtGroupAnnouncement } from '../../../vrchat/postLtAnnouncement';
import { postTweet, postTweetWithImage } from '../../../x/xBot';
import { config } from '../../config';
import { xPostUrl } from '../../shared/x-post-url';
import { vrchatTextOf, vrchatTitleOf, waitingTargets, xTextOf } from './notice';
import { noticeStore } from './store';
import { Notice, NOTICE_TARGET_LABELS, NOTICE_TARGETS, NoticeTarget } from './types';

/*
 * 予約した告知を、出し先（X・Discord のお知らせ・VRChat グループ）へ投稿する。
 * 告知は外向きの操作で取り消せないので、出せた出し先は 1 つずつ控え、やり直しても二重に出さない。
 */

/** 投稿に使う中身。予約したレコードのほか、まだ保存していない入力中の内容も渡せる。 */
export type NoticeContent = Pick<Notice, 'isProd' | 'text' | 'xText' | 'vrchatText' | 'vrchatTitle' | 'mention' | 'vrchatNotify' | 'imagePath'>;

function imageOf(notice: NoticeContent): string | null {
  return notice.imagePath && fs.existsSync(notice.imagePath) ? notice.imagePath : null;
}

async function postToX(notice: NoticeContent): Promise<string> {
  const image = imageOf(notice);
  const id = image
    ? await postTweetWithImage(xTextOf(notice), image, notice.isProd)
    : await postTweet(xTextOf(notice), notice.isProd);
  return xPostUrl(id, notice.isProd);
}

/** quiet なら、ロールへのメンションは文面に出すだけで、通知は飛ばさない（テストで出すとき）。 */
async function postToDiscord(client: Client, notice: NoticeContent, quiet = false): Promise<string> {
  const channelId = notice.isProd ? config.publicChannelId : config.testChannelId;
  if (!channelId) throw new Error('お知らせチャンネルが設定されていません');
  const channel = await client.channels.fetch(channelId) as TextChannel | null;
  if (!channel) throw new Error(`お知らせチャンネルを取得できません: ${channelId}`);

  const roleId = notice.mention ? config.announceRoleId : '';
  const image = imageOf(notice);
  const message = await channel.send({
    content: [roleId ? `<@&${roleId}>` : '', notice.text].filter(Boolean).join('\n'),
    files: image ? [new AttachmentBuilder(image)] : [],
    // 自由に書いた本文なので、明示したロール以外にはメンションを飛ばさない
    allowedMentions: { roles: roleId && !quiet ? [roleId] : [] },
  });
  return message.url;
}

async function postToVrchat(notice: NoticeContent): Promise<string> {
  if (!config.vrcStateDir) throw new Error('VRChat が設定されていません（VRC_STATE_DIR）');
  const id = await postLtGroupAnnouncement({
    isProd: notice.isProd,
    title: vrchatTitleOf(notice),
    body: vrchatTextOf(notice),
    sendNotification: notice.vrchatNotify,
  });
  return id || '投稿済み';
}

/** いま投稿している告知。定期実行とボタンが同じ告知を同時に出さないようにする。 */
const inFlight = new Set<string>();

/**
 * まだ出していない出し先に投稿し、結果の行（運営への報告）を返す。
 * 出し先ごとに控えを書くので、途中で止まっても、出せた分はもう出さない。
 * only を渡すと、その出し先だけに出す（出し先ごとに日時を分けた告知）。時刻を待っている出し先が残れば、予約中に戻す。
 * 取り消された告知・下書き・ほかで投稿中の告知には何もせず、null を返す。
 */
export async function postNotice(
  client: Client,
  id: string,
  only: readonly NoticeTarget[] = NOTICE_TARGETS,
): Promise<{ notice: Notice; lines: string[] } | null> {
  if (inFlight.has(id)) return null;
  inFlight.add(id);
  try {
    let notice = noticeStore.get(id);
    if (!notice || notice.status === 'cancelled' || notice.status === 'done' || notice.status === 'draft') return null;
    notice = noticeStore.update(id, { status: 'posting' });

    const post: Record<NoticeTarget, () => Promise<string>> = {
      x: () => postToX(notice!),
      discord: () => postToDiscord(client, notice!),
      vrchat: () => postToVrchat(notice!),
    };
    const lines: string[] = [];
    for (const target of NOTICE_TARGETS) {
      if (!notice.targets.includes(target) || !only.includes(target)) continue;
      const label = NOTICE_TARGET_LABELS[target];
      if (notice.results[target]?.ref) {
        lines.push(`⏭️ ${label}: 投稿済み`);
        continue;
      }
      try {
        const ref = await post[target]();
        notice = noticeStore.update(id, {
          results: { ...notice.results, [target]: { ref, postedAt: new Date().toISOString(), error: null } },
        });
        lines.push(`✅ ${label}: ${ref}`);
      } catch (error) {
        console.error(`予約した告知の投稿に失敗しました (${id} ${target}):`, error);
        const detail = error instanceof Error ? error.message : String(error);
        notice = noticeStore.update(id, {
          results: { ...notice.results, [target]: { ref: null, postedAt: null, error: detail } },
        });
        lines.push(`❌ ${label}: 失敗 — ${detail}`);
      }
    }
    const allPosted = notice.targets.every(target => notice!.results[target]?.ref);
    notice = noticeStore.update(id, { status: allPosted ? 'done' : waitingTargets(notice).length > 0 ? 'scheduled' : 'failed' });
    return { notice, lines };
  } finally {
    inFlight.delete(id);
  }
}

/**
 * 告知の中身を、テスト用のアカウント・チャンネル・グループに今すぐ出して、結果の行を返す。
 * 本番で出す前に、実際の見え方を確かめるためのもの。予約の状態や出し先ごとの控えには触らないので、
 * 予約した告知はこの後も予定どおりに出る。Discord のロールへのメンションは、文面に出すだけで通知しない。
 */
export async function postNoticeTest(
  client: Client,
  content: Omit<NoticeContent, 'isProd'>,
  targets: readonly NoticeTarget[],
): Promise<string[]> {
  const notice: NoticeContent = { ...content, isProd: false };
  const post: Record<NoticeTarget, () => Promise<string>> = {
    x: () => postToX(notice),
    discord: () => postToDiscord(client, notice, true),
    vrchat: () => postToVrchat(notice),
  };
  const lines: string[] = [];
  for (const target of NOTICE_TARGETS) {
    if (!targets.includes(target)) continue;
    const label = NOTICE_TARGET_LABELS[target];
    try {
      lines.push(`✅ ${label}（テスト）: ${await post[target]()}`);
    } catch (error) {
      console.error(`告知のテスト投稿に失敗しました (${target}):`, error);
      lines.push(`❌ ${label}（テスト）: 失敗 — ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return lines;
}
