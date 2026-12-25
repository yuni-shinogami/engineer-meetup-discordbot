import path from 'path';
import { Client } from 'discord.js';
import { config } from '../../config';
import { AdminWebHandler, BadRequest, readJson, sendJson, sendPage } from '../../shared/admin-web';
import { formatDateKey, formatMeetupDate, parseDateKey } from '../../shared/meetup-dates';
import { MAX_BOARD_DATES, notifyStaff, postBoard, refreshBoard, resolveNames, staffRoleId } from './shift';
import { shiftStore } from './store';

/*
 * シフトの管理画面（Web）。主催が、希望を募集する期間を決めて Discord にシフト表を出し、
 * スタッフから出た希望を見て、担当を承認する。スタッフが希望を出すのは Discord のシフト表のボタン。
 */

const SHIFT_HTML = path.join(__dirname, 'web-assets', 'shift.html');

const person = (userId: string) => ({ id: userId, name: shiftStore.nameOf(userId) });

/** 画面に渡す、今日以降の開催日ごとの状態（募集しているか・担当・希望者）。 */
async function state(client: Client, login: string, now: Date) {
  const today = formatDateKey(now);
  const dates = shiftStore.knownDates().filter(date => date >= today);
  // 名前の控えが無い人（前の形式で入った担当など）は、Discord から名前を引く
  await resolveNames(client, dates.flatMap(date => [...shiftStore.wishesOn(date), ...(shiftStore.get(date) ? [shiftStore.get(date)!.userId] : [])]));
  return {
    me: login,
    today,
    weekday: config.meetupWeekday,
    defaultCount: config.shiftWeeks,
    maxDates: MAX_BOARD_DATES,
    dates: dates.map(date => {
      const host = shiftStore.get(date);
      return {
        date,
        label: formatMeetupDate(date),
        open: shiftStore.isOpen(date),
        host: host ? person(host.userId) : null,
        wishes: shiftStore.wishesOn(date).map(person),
      };
    }),
  };
}

function futureDate(value: unknown, now: Date): string {
  const date = typeof value === 'string' && parseDateKey(value) ? value : null;
  if (!date) throw new BadRequest('日付を読めませんでした。');
  if (date < formatDateKey(now)) throw new BadRequest(`${formatMeetupDate(date)} はもう過ぎています。`);
  return date;
}

/**
 * 本人に DM で知らせる（届かなければシフトのチャンネル）。DM で届かなかったことは画面に返す。
 * 知らせられなくても、担当の変更そのものは済んでいるので、理由を返すだけにする。
 */
async function announce(client: Client, userId: string, text: string): Promise<string | null> {
  try {
    const via = await notifyStaff(client, userId, text);
    return via === 'channel' ? `${shiftStore.nameOf(userId)} さんに DM を送れなかったので、シフトのチャンネルで知らせました。` : null;
  } catch (error) {
    console.error('シフトの知らせを送れませんでした:', error);
    return `Discord に知らせられませんでした: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export const shiftWebHandler: AdminWebHandler = async ({ req, res, client, method, parts, login }) => {
  if (method === 'GET' && parts.length === 1 && parts[0] === 'shift') {
    sendPage(res, SHIFT_HTML);
    return true;
  }
  if (parts[0] !== 'api' || parts[1] !== 'shift') return false;
  const action = parts[2];
  const now = new Date();

  if (method === 'GET' && !action) {
    sendJson(res, 200, await state(client, login, now));
    return true;
  }
  if (method !== 'POST') return false;
  const body = await readJson(req);

  // 期間を決めて希望を募集する。選んだ開催日を募集中にして、Discord にシフト表を出す
  if (action === 'recruit') {
    const dates = Array.isArray(body['dates']) ? [...new Set(body['dates'].map(value => futureDate(value, now)))].sort() : [];
    if (dates.length === 0) throw new BadRequest('募集する日を 1 日以上選んでください。');
    const today = formatDateKey(now);
    const total = new Set([...shiftStore.openDates().filter(date => date >= today), ...dates]).size;
    if (total > MAX_BOARD_DATES) {
      throw new BadRequest(`募集中の日が ${MAX_BOARD_DATES} 日を超えます（シフト表のボタンの数の上限）。期間を短くするか、先に済んだ日の募集をやめてください。`);
    }
    shiftStore.addOpenDates(dates);
    const role = body['mention'] !== false ? staffRoleId() : '';
    const range = dates.length > 1 ? `${formatMeetupDate(dates[0]!)}〜${formatMeetupDate(dates[dates.length - 1]!)}` : formatMeetupDate(dates[0]!);
    await postBoard(client, `${role ? `<@&${role}> ` : ''}📅 主催のシフトの希望を募集します（${range}）。入れる日のボタンを押してください。`, role ? [role] : []);
    sendJson(res, 200, await state(client, login, now));
    return true;
  }

  const date = futureDate(body['date'], now);

  // 希望者の中から担当を決める
  if (action === 'approve') {
    const userId = typeof body['userId'] === 'string' ? body['userId'] : '';
    if (!shiftStore.wishesOn(date).includes(userId)) throw new BadRequest('この人は、この日に希望を出していません。画面を読み直してください。');
    const previous = shiftStore.get(date);
    if (previous?.userId === userId) throw new BadRequest('この人は、もう担当に決まっています。');
    shiftStore.set(date, userId, login);
    // 入れ替えで外れた人にも知らせる（チャンネルに出さないので、知らせないと本人が気づけない）
    const warnings = [
      await announce(client, userId, `✅ ${formatMeetupDate(date)} の主催の担当に決まりました。よろしくお願いします！`),
      previous ? await announce(client, previous.userId, `ℹ️ ${formatMeetupDate(date)} の主催の担当は、ほかの方に入れ替わりました。`) : null,
    ].filter(Boolean);
    const warning = warnings.length ? warnings.join('\n') : null;
    await refreshBoard(client);
    sendJson(res, 200, { ...await state(client, login, now), warning });
    return true;
  }
  // 決めた担当を外す（希望は残るので、ほかの人を承認し直せる）
  if (action === 'unapprove') {
    const previous = shiftStore.get(date);
    if (!previous) throw new BadRequest('この日は、担当が決まっていません。画面を読み直してください。');
    shiftStore.clear(date);
    const warning = await announce(client, previous.userId, `ℹ️ ${formatMeetupDate(date)} の主催の担当から外れました。`);
    await refreshBoard(client);
    sendJson(res, 200, { ...await state(client, login, now), warning });
    return true;
  }
  // その日の募集をやめる（休みの日など）。出ていた希望と、決めた担当は残す
  if (action === 'close') {
    if (!shiftStore.closeDate(date)) throw new BadRequest('この日は、いま募集していません。画面を読み直してください。');
    await refreshBoard(client);
    sendJson(res, 200, await state(client, login, now));
    return true;
  }
  return false;
};
