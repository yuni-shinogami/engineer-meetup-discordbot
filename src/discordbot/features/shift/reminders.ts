import { Client, TextChannel } from 'discord.js';
import { config } from '../../config';
import { storage } from '../../storage';
import { formatDateKey, formatMeetupDate, upcomingMeetupDates } from '../../shared/meetup-dates';
import { shiftBoard, shiftHostOn, staffRoleId } from './shift';

/*
 * シフトの定期的な知らせ（scheduler.ts の cron から呼ぶ。時刻は schedules.ts）。
 * 送り先は SHIFT_CHANNEL_ID（未設定なら運営チャンネル）。
 */

async function shiftChannel(client: Client): Promise<TextChannel | null> {
  const channelId = config.shiftChannelId || config.operationsChannelId;
  return await client.channels.fetch(channelId) as TextChannel | null;
}

/**
 * 担当へのリマインド。'eve' は前日に明日の担当へ、'day' は当日に今日の担当へ送る。
 * 担当がいない日と、開催確認に NO と答えた週は送らない。送ったら true。
 */
export async function triggerShiftReminder(client: Client, when: 'eve' | 'day', now: Date = new Date()): Promise<boolean> {
  try {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (when === 'eve' ? 1 : 0));
    const date = formatDateKey(target);
    const host = shiftHostOn(date);
    if (!host) return false;
    // 開催確認がまだ答えられていない週は、開催するつもりで知らせる
    if (storage.confirmAnswered && !storage.isScheduled) return false;
    const channel = await shiftChannel(client);
    await channel?.send({
      content: `<@${host}> ${when === 'eve' ? '明日' : '今夜'} ${formatMeetupDate(date)} の主催の担当です。よろしくお願いします！`,
      allowedMentions: { users: [host] },
    });
    return true;
  } catch (error) {
    console.error('Failed to send shift reminder:', error);
    return false;
  }
}

/**
 * 直近の開催日（SHIFT_OPEN_NOTICE_WEEKS 回分）に担当が決まっていない日があれば、スタッフに知らせてシフト表を出す。
 * 全部決まっていれば何も送らない。送ったら true。
 */
export async function triggerShiftOpenNotice(client: Client, now: Date = new Date()): Promise<boolean> {
  try {
    const open = upcomingMeetupDates(config.shiftOpenNoticeWeeks, now).filter(date => !shiftHostOn(date));
    if (open.length === 0) return false;
    const roleId = staffRoleId();
    const board = shiftBoard(
      now,
      `${roleId ? `<@&${roleId}> ` : ''}📅 主催の担当がまだ決まっていない日があります: ${open.map(formatMeetupDate).join('、')}`,
    );
    const channel = await shiftChannel(client);
    // スタッフのロールにだけ通知する。表の中の担当には通知しない
    await channel?.send({ ...board, allowedMentions: { roles: roleId ? [roleId] : [] } });
    return true;
  } catch (error) {
    console.error('Failed to send shift open notice:', error);
    return false;
  }
}
