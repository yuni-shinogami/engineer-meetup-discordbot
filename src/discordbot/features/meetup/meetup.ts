import { Client, TextChannel, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { config } from '../../config';
import { storage } from '../../storage';
import { postAnnouncement } from '../../../x/postAnnouncement';
import { xPostUrl } from '../../shared/x-post-url';
import { buildCustomId } from '../../interactions';
import { formatSlashDate, upcomingMeetupDates } from '../../shared/meetup-dates';

/**
 * 開催確認ボタンの customId。
 * コロンを含まない旧形式だが、interactions.ts のディスパッチャが
 * 単一セグメントの ID を文字列全体のキーとして扱うため、
 * 既に投稿済みのボタンを壊さないようこのまま維持している。
 */
export const CONFIRM_MEETUP_YES = 'confirm_meetup_yes';
export const CONFIRM_MEETUP_NO = 'confirm_meetup_no';

/** 事前告知の時刻を過ぎてから開催が決まったときに出す「今すぐ投稿」ボタン。引数は prod / test。 */
export const LATE_PRE_ANNOUNCE_BUTTON = 'meetup:late-pre-announce';

/** 開催確認を送り、送ったメッセージの ID を返す。 */
export async function sendConfirmMeetupToChannel(client: Client, channelId: string): Promise<string> {
  const channel = await client.channels.fetch(channelId) as TextChannel;
  if (!channel) throw new Error('チャンネルが見つかりません');

  const row = new ActionRowBuilder<ButtonBuilder>()
    .addComponents(
      new ButtonBuilder()
        .setCustomId(CONFIRM_MEETUP_YES)
        .setLabel('YES (開催する)')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(CONFIRM_MEETUP_NO)
        .setLabel('NO (開催しない)')
        .setStyle(ButtonStyle.Secondary),
    );

  const message = await channel.send({
    content: '【運営確認】今週エンジニア集会やる？',
    components: [row],
  });
  return message.id;
}

/**
 * 本番の開催確認を送ったら、それを最新として覚え、前の開催確認がまだ答えられていなければボタンを消す。
 * 古い開催確認のボタンは押されても受け付けない（confirm-meetup.ts）が、押せる見た目のままだと紛らわしいので閉じておく。
 * 前のメッセージを直せなくても（消されていたなど）、新しい開催確認は使えるので続ける。
 */
export async function rememberConfirmMessage(client: Client, channelId: string, messageId: string): Promise<void> {
  const previous = storage.confirmMessageId;
  storage.confirmMessageId = messageId;
  if (!previous || previous === messageId) return;
  try {
    const channel = await client.channels.fetch(channelId) as TextChannel;
    const old = await channel.messages.fetch(previous);
    if (old.components.length === 0) return;  // もう答えてある
    await old.edit({ content: `${old.content}\n\n（新しい開催確認を送ったので、こちらは締め切りました）`, components: [] });
  } catch (error) {
    console.error('前の開催確認のボタンを消せませんでした:', error);
  }
}

export function buildLatePreAnnounceRow(isProd: boolean): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(buildCustomId(LATE_PRE_ANNOUNCE_BUTTON, isProd ? 'prod' : 'test'))
      .setLabel('今すぐ事前告知を投稿する')
      .setStyle(ButtonStyle.Primary),
  );
}

export async function executePreAnnounce(isProd: boolean): Promise<string> {
  // 開催日の算出は LT 側と同じ `MEETUP_WEEKDAY` に従わせる（曜日の定義を二重に持たない）
  const dateStr = formatSlashDate(upcomingMeetupDates(1)[0] ?? '');
  const tweetId = await postAnnouncement(dateStr, isProd);

  const postUrl = xPostUrl(tweetId, isProd);

  // テストの事前告知は別の組に控える（本番の引用元を上書きしない）
  const announcement = storage.announcement(isProd);
  announcement.lastTweetId = tweetId;
  announcement.preAnnouncePostUrl = postUrl;
  if (isProd) storage.preAnnounceMissed = false;

  return postUrl;
}
