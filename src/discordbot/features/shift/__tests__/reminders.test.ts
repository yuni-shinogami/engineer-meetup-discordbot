import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Client } from 'discord.js';

const mocks = vi.hoisted(() => ({
  shifts: new Map<string, { userId: string }>(),
  config: {
    staffRoleId: 'role-staff',
    operatorRoleId: 'role-op',
    shiftWeeks: 3,
    shiftOpenNoticeWeeks: 2,
    shiftChannelId: '',
    operationsChannelId: 'ch-ops',
    meetupWeekday: 5,
    ltDateCandidates: 8,
  },
  storage: { confirmAnswered: false, isScheduled: false },
}));

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../../../storage', () => ({ storage: mocks.storage }));
vi.mock('../store', () => ({ shiftStore: { get: (date: string) => mocks.shifts.get(date) } }));

import { triggerShiftOpenNotice, triggerShiftReminder } from '../reminders';

type Sent = { content: string; allowedMentions: unknown; components?: unknown[] };

function client() {
  const send = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn().mockResolvedValue({ send });
  return { client: { channels: { fetch } } as unknown as Client, send, fetch };
}

const sent = (send: ReturnType<typeof vi.fn>) => send.mock.calls[0]![0] as Sent;

// 2026-12-25 は金曜
const MONDAY = new Date(2026, 11, 21, 12, 5);
const THURSDAY = new Date(2026, 11, 24, 20, 0);
const FRIDAY = new Date(2026, 11, 25, 18, 0);

beforeEach(() => {
  mocks.shifts.clear();
  mocks.config.shiftChannelId = '';
  mocks.storage.confirmAnswered = false;
  mocks.storage.isScheduled = false;
});

describe('担当へのリマインド', () => {
  it('前日は、明日の担当に運営チャンネルで知らせる', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    const c = client();
    expect(await triggerShiftReminder(c.client, 'eve', THURSDAY)).toBe(true);
    expect(c.fetch).toHaveBeenCalledWith('ch-ops');
    expect(sent(c.send).content).toContain('<@u1> 明日 12月25日(金) の主催の担当です');
    expect(sent(c.send).allowedMentions).toEqual({ users: ['u1'] });
  });

  it('当日は、今日の担当に知らせる', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    const c = client();
    expect(await triggerShiftReminder(c.client, 'day', FRIDAY)).toBe(true);
    expect(sent(c.send).content).toContain('<@u1> 今夜 12月25日(金) の主催の担当です');
  });

  it('送り先のチャンネルを指定していれば、そこへ送る', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    mocks.config.shiftChannelId = 'ch-shift';
    const c = client();
    await triggerShiftReminder(c.client, 'day', FRIDAY);
    expect(c.fetch).toHaveBeenCalledWith('ch-shift');
  });

  it('担当がいない日は送らない', async () => {
    const c = client();
    expect(await triggerShiftReminder(c.client, 'eve', THURSDAY)).toBe(false);
    expect(await triggerShiftReminder(c.client, 'day', THURSDAY)).toBe(false);
    expect(c.send).not.toHaveBeenCalled();
  });

  it('開催確認に NO と答えた週は送らない', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    mocks.storage.confirmAnswered = true;
    const c = client();
    expect(await triggerShiftReminder(c.client, 'day', FRIDAY)).toBe(false);
    expect(c.send).not.toHaveBeenCalled();
  });

  it('開催確認に YES と答えた週は送る', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    mocks.storage.confirmAnswered = true;
    mocks.storage.isScheduled = true;
    const c = client();
    expect(await triggerShiftReminder(c.client, 'day', FRIDAY)).toBe(true);
  });

  it('送れなくても例外を外に出さない', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    const c = client();
    c.fetch.mockRejectedValue(new Error('Missing Access'));
    expect(await triggerShiftReminder(c.client, 'day', FRIDAY)).toBe(false);
  });
});

describe('空いている日の知らせ', () => {
  it('直近の開催日に担当がいない日があれば、スタッフのロールに知らせてシフト表を出す', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    const c = client();
    expect(await triggerShiftOpenNotice(c.client, MONDAY)).toBe(true);
    const message = sent(c.send);
    const [heading] = message.content.split('\n');
    expect(heading).toContain('<@&role-staff>');
    expect(heading).toContain('1月1日(金)');
    expect(heading).not.toContain('12月25日(金)');
    // 通知するのはスタッフのロールだけ。表の中の担当には通知しない
    expect(message.allowedMentions).toEqual({ roles: ['role-staff'] });
    expect(message.components).toHaveLength(1);
  });

  it('直近の開催日がすべて決まっていれば、何も送らない', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1' });
    mocks.shifts.set('2027-01-01', { userId: 'u2' });
    const c = client();
    expect(await triggerShiftOpenNotice(c.client, MONDAY)).toBe(false);
    expect(c.send).not.toHaveBeenCalled();
  });
});
