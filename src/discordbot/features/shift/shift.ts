import { ActionRowBuilder, APIInteractionGuildMember, ButtonBuilder, ButtonStyle, GuildMember } from 'discord.js';
import { config } from '../../config';
import { buildCustomId } from '../../interactions';
import { formatMeetupDate, formatShortDate, parseDateKey, upcomingMeetupDates } from '../../shared/meetup-dates';
import { shiftStore } from './store';

/*
 * スタッフのシフト（その開催日に、主催の代わりに進行する担当）。
 * スタッフはロールで決める。増えたり減ったりしても、Discord でロールを付け外しするだけで済む。
 * 担当は 1 日に 1 人。誰も入っていない日は、いつもどおり主催が進行する。
 */

export const SHIFT_TOGGLE_BUTTON = 'shift:toggle';

/** ボタンは 1 メッセージに 5 行 × 5 個まで */
const MAX_BUTTONS = 25;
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

/** シフトに入れる人か。スタッフのロールか運営ロールを持つ人。 */
export function memberIsStaff(member: MemberLike): boolean {
  return hasRole(member, staffRoleId()) || hasRole(member, config.operatorRoleId);
}

/** シフト表に並べる開催日（直近から SHIFT_WEEKS 回分）。 */
export function shiftDates(from: Date = new Date()): string[] {
  return upcomingMeetupDates(Math.min(config.shiftWeeks, MAX_BUTTONS), from);
}

/** その日が開催曜日か。シフトは開催曜日にだけ登録する。 */
export function isMeetupDate(date: string): boolean {
  return parseDateKey(date)?.getDay() === config.meetupWeekday;
}

/** その日の主催の担当（Discord のユーザー ID）。決まっていなければ null。 */
export function shiftHostOn(date: string): string | null {
  return shiftStore.get(date)?.userId ?? null;
}

/**
 * シフト表のメッセージ。日付ごとのボタンで、スタッフが自分を入れたり外したりする。
 * 表を出すたびに担当へ通知が飛ばないよう、メンションは表示だけにする。
 */
export function shiftBoard(from: Date = new Date(), heading = '📅 **主催のシフト**') {
  const dates = shiftDates(from);
  const lines = dates.map(date => {
    const host = shiftHostOn(date);
    return `・${formatMeetupDate(date)}　${host ? `<@${host}>` : '未定'}`;
  });
  const buttons = dates.map(date => {
    const taken = shiftHostOn(date) !== null;
    return new ButtonBuilder()
      .setCustomId(buildCustomId(SHIFT_TOGGLE_BUTTON, date))
      .setLabel(`${formatShortDate(date)} ${taken ? '外れる' : '入る'}`)
      .setStyle(taken ? ButtonStyle.Secondary : ButtonStyle.Primary);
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
      '日付のボタンで、その日の担当に入ります。自分が入っている日のボタンを押すと外れます。',
      '担当がいない日は、いつもどおり主催が進行します。',
    ].join('\n'),
    components: rows,
    allowedMentions: { parse: [] },
  };
}
