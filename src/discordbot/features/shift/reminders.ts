import { Client } from 'discord.js';
import { config } from '../../config';
import { storage } from '../../storage';
import { formatDateKey, formatMeetupDate } from '../../shared/meetup-dates';
import { boardDates, shiftBoard, shiftChannel, shiftHostOn, staffRoleId } from './shift';
import { shiftStore } from './store';

/*
 * シフトの定期的な知らせ（scheduler.ts の cron から呼ぶ。時刻は schedules.ts）。
 * 送り先は SHIFT_CHANNEL_ID（未設定なら運営チャンネル）。
 */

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
 * 希望を募集している直近の開催日（SHIFT_OPEN_NOTICE_WEEKS 回分）に、担当が決まっていない日があれば知らせてシフト表を出す。
 * 希望が出ていない日があればスタッフに、希望が出ていて承認を待っている日があれば運営に知らせる。
 * 募集していない日（主催が進行するつもりの日）は知らせない。全部決まっていれば何も送らない。送ったら true。
 */
export async function triggerShiftOpenNotice(client: Client, now: Date = new Date()): Promise<boolean> {
  try {
    const open = boardDates(now).slice(0, config.shiftOpenNoticeWeeks).filter(date => !shiftHostOn(date));
    if (open.length === 0) return false;
    const waiting = open.filter(date => shiftStore.wishesOn(date).length > 0);
    const empty = open.filter(date => shiftStore.wishesOn(date).length === 0);
    const roles = [
      ...(empty.length && staffRoleId() ? [staffRoleId()] : []),
      ...(waiting.length && config.operatorRoleId ? [config.operatorRoleId] : []),
    ].filter((role, i, all) => all.indexOf(role) === i);
    const parts = [
      ...(empty.length ? [`希望がまだ出ていない日: ${empty.map(formatMeetupDate).join('、')}`] : []),
      ...(waiting.length ? [`希望が出ていて、承認を待っている日: ${waiting.map(formatMeetupDate).join('、')}`] : []),
    ];
    const board = shiftBoard(now, `${roles.map(role => `<@&${role}>`).join(' ')} 📅 主催の担当がまだ決まっていない日があります（${parts.join('／')}）`.trim());
    const channel = await shiftChannel(client);
    // 通知するのはロールだけ。表の中の担当や希望者には通知しない
    const message = await channel?.send({ ...board, allowedMentions: { roles } });
    if (channel && message) shiftStore.board = { channelId: channel.id, messageId: message.id };
    return true;
  } catch (error) {
    console.error('Failed to send shift open notice:', error);
    return false;
  }
}
