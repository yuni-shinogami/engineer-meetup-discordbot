import { ActionRowBuilder, APIInteractionGuildMember, ButtonBuilder, ButtonStyle, Client, GuildMember, TextChannel } from 'discord.js';
import { config } from '../../config';
import { buildCustomId } from '../../interactions';
import { formatDateKey, formatMeetupDate, formatShortDate, parseDateKey } from '../../shared/meetup-dates';
import { shiftStore } from './store';

/*
 * スタッフのシフト（その開催日に、主催の代わりに進行する担当）。
 *
 * 主催が管理画面で期間を決めて希望を募集し、スタッフはシフト表のボタンで「入れる日」に希望を出す。
 * 主催が希望者の中から担当を承認すると、その日の担当が決まる。担当は 1 日に 1 人で、
 * 担当がいない日は、いつもどおり主催が進行する。
 * スタッフはロールで決める。増えたり減ったりしても、Discord でロールを付け外しするだけで済む。
 */

/** シフト表の日付のボタン。押した人の、その日の希望を入れる・外す。 */
export const SHIFT_TOGGLE_BUTTON = 'shift:toggle';

/** ボタンは 1 メッセージに 5 行 × 5 個まで。シフト表に出せる開催日もこの数まで */
export const MAX_BOARD_DATES = 25;
const BUTTONS_PER_ROW = 5;

/** スタッフのロール。専用の指定が無ければ運営ロールの人をスタッフとして扱う。 */
export function staffRoleId(): string {
  return config.staffRoleId || config.operatorRoleId;
}

type MemberLike = GuildMember | APIInteractionGuildMember | { roles: string[] } | null;

function hasRole(member: MemberLike, roleId: string): boolean {
  if (!member || !roleId) return false;
  if (member instanceof GuildMember) return member.roles.cache.has(roleId);
  return Array.isArray(member.roles) && member.roles.includes(roleId);
}

/** 希望を出せる人か。スタッフのロールか運営ロールを持つ人。 */
export function memberIsStaff(member: MemberLike): boolean {
  return hasRole(member, staffRoleId()) || hasRole(member, config.operatorRoleId);
}

/** その日が開催曜日か。 */
export function isMeetupDate(date: string): boolean {
  return parseDateKey(date)?.getDay() === config.meetupWeekday;
}

/** その日の主催の担当（Discord のユーザー ID）。決まっていなければ null。 */
export function shiftHostOn(date: string): string | null {
  return shiftStore.get(date)?.userId ?? null;
}

/** 名前を引けなかった人。Bot を起動し直すまで、同じ人を何度も引きにいかない（管理画面は 30 秒おきに読み直す）。 */
const unresolvedNames = new Set<string>();

/**
 * 表示名の控えが無い人の名前を、Discord から引いて控える。サーバーでの表示名を使い、サーバーにいなければアカウントの名前を使う。
 * 名前を控えるのは希望のボタンを押したときなので、前の形式で入った担当や、/shift set で決めた担当には控えが無いことがある。
 */
export async function resolveNames(client: Client, userIds: readonly string[]): Promise<void> {
  for (const userId of new Set(userIds)) {
    if (shiftStore.hasName(userId) || unresolvedNames.has(userId)) continue;
    try {
      const guild = await client.guilds.fetch(config.guildId);
      const member = await guild.members.fetch(userId);
      shiftStore.rememberName(userId, member.displayName);
    } catch {
      try {
        const user = await client.users.fetch(userId);
        shiftStore.rememberName(userId, user.globalName ?? user.username);
      } catch (error) {
        unresolvedNames.add(userId);
        console.error(`シフトの担当・希望者の名前を引けませんでした (${userId}):`, error);
      }
    }
  }
}

/** シフト表に出す開催日。希望を募集している日のうち、今日以降のもの（早い順、ボタンの数まで）。 */
export function boardDates(from: Date = new Date()): string[] {
  const today = formatDateKey(from);
  return shiftStore.openDates().filter(date => date >= today).slice(0, MAX_BOARD_DATES);
}

/** シフトの知らせを送るチャンネル。SHIFT_CHANNEL_ID（未設定なら運営チャンネル）。 */
export async function shiftChannel(client: Client): Promise<TextChannel | null> {
  const channelId = config.shiftChannelId || config.operationsChannelId;
  return await client.channels.fetch(channelId) as TextChannel | null;
}

/**
 * シフト表のメッセージ。日付ごとに担当か希望者を並べ、スタッフは日付のボタンで自分の希望を入れたり外したりする。
 * 表を出すたびに通知が飛ばないよう、メンションは表示だけにする。
 */
export function shiftBoard(from: Date = new Date(), heading = '📅 **主催のシフト**（希望を募集中）') {
  const dates = boardDates(from);
  if (dates.length === 0) {
    return { content: `${heading}\nいま希望を募集している日程はありません。`, components: [], allowedMentions: { parse: [] } };
  }
  const mention = (userId: string) => `<@${userId}>`;
  const lines = dates.map(date => {
    const host = shiftHostOn(date);
    const wishes = shiftStore.wishesOn(date);
    if (host) return `・${formatMeetupDate(date)}　担当: ${mention(host)}`;
    return `・${formatMeetupDate(date)}　希望: ${wishes.length ? wishes.map(mention).join(' ') : 'まだいません'}`;
  });
  const buttons = dates.map(date => {
    const decided = shiftHostOn(date) !== null;
    const count = shiftStore.wishesOn(date).length;
    return new ButtonBuilder()
      .setCustomId(buildCustomId(SHIFT_TOGGLE_BUTTON, date))
      .setLabel(decided ? `${formatShortDate(date)} 決定` : `${formatShortDate(date)} 希望${count ? `（${count}）` : ''}`)
      .setStyle(decided ? ButtonStyle.Secondary : ButtonStyle.Primary)
      // 担当が決まった日は、もう希望を受け付けない
      .setDisabled(decided);
  });
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(i, i + BUTTONS_PER_ROW)));
  }
  return {
    content: [
      heading,
      ...lines,
      '',
      '入れる日のボタンを押すと希望が入り、もう一度押すと外れます。',
      '担当は主催が希望の中から決めて、本人に DM でお知らせします。担当がいない日は、いつもどおり主催が進行します。',
    ].join('\n'),
    components: rows,
    allowedMentions: { parse: [] },
  };
}

/**
 * スタッフ本人に DM で知らせる。DM が届かないとき（本人が DM を受け取らない設定にしているなど）は、
 * シフトのチャンネルでメンションして知らせる。どちらで知らせたかを返す。どちらもできなければ例外。
 */
export async function notifyStaff(client: Client, userId: string, text: string): Promise<'dm' | 'channel'> {
  try {
    const user = await client.users.fetch(userId);
    await user.send(text);
    return 'dm';
  } catch (error) {
    console.error(`シフトの DM を送れませんでした (${userId})。チャンネルで知らせます:`, error);
  }
  const channel = await shiftChannel(client);
  if (!channel) throw new Error('シフトの知らせを送るチャンネルを取得できません');
  await channel.send({ content: `<@${userId}> ${text}`, allowedMentions: { users: [userId] } });
  return 'channel';
}

/** シフト表をシフトのチャンネルに出して、最後に出した表として控える。 */
export async function postBoard(client: Client, heading?: string, mentionRoles: string[] = []): Promise<void> {
  const channel = await shiftChannel(client);
  if (!channel) throw new Error('シフトの知らせを送るチャンネルを取得できません');
  const board = shiftBoard(new Date(), heading);
  const message = await channel.send({ ...board, allowedMentions: { roles: mentionRoles } });
  shiftStore.board = { channelId: channel.id, messageId: message.id };
}

/**
 * 最後に出したシフト表を、今の担当と希望で描き直す（管理画面での承認や /shift set の後に呼ぶ）。
 * 表が消されているなどで直せなくても、担当や希望そのものは変わっているので、ログに残すだけにする。
 */
export async function refreshBoard(client: Client): Promise<void> {
  const ref = shiftStore.board;
  if (!ref) return;
  try {
    const channel = await client.channels.fetch(ref.channelId) as TextChannel | null;
    const message = await channel?.messages.fetch(ref.messageId);
    // 見出し（募集を出したときの 1 行目）は、出したときのまま残す
    const heading = message?.content.split('\n')[0];
    await message?.edit(shiftBoard(new Date(), heading));
  } catch (error) {
    console.error('シフト表を描き直せませんでした:', error);
  }
}
