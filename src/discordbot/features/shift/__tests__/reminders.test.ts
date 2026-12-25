import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Client } from 'discord.js';

const mocks = vi.hoisted(() => ({
  config: {
    staffRoleId: 'role-staff',
    operatorRoleId: 'role-op',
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
vi.mock('../store', async () => ({ shiftStore: (await import('./fake-store')).fakeStore }));

import { triggerShiftOpenNotice, triggerShiftReminder } from '../reminders';
import { fakeStore } from './fake-store';

type Sent = { content: string; allowedMentions: unknown; components?: unknown[] };

function client() {
  const send = vi.fn().mockResolvedValue({ id: 'msg-notice' });
  const fetch = vi.fn().mockResolvedValue({ id: 'ch-ops', send });
  const dm = vi.fn().mockResolvedValue({ id: 'msg-dm' });
  const fetchUser = vi.fn().mockResolvedValue({ send: dm });
  return { client: { channels: { fetch }, users: { fetch: fetchUser } } as unknown as Client, send, fetch, dm, fetchUser };
}

const sent = (send: ReturnType<typeof vi.fn>) => send.mock.calls[0]![0] as Sent;

// 2026-12-25 は金曜
const MONDAY = new Date(2026, 11, 21, 12, 5);
const THURSDAY = new Date(2026, 11, 24, 20, 0);
const FRIDAY = new Date(2026, 11, 25, 18, 0);

beforeEach(() => {
  fakeStore.reset();
  mocks.config.shiftChannelId = '';
  mocks.storage.confirmAnswered = false;
  mocks.storage.isScheduled = false;
});

describe('担当へのリマインド', () => {
  it('前日は明日の担当に、当日は今日の担当に、DM で知らせる（チャンネルには出さない）', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    const eve = client();
    expect(await triggerShiftReminder(eve.client, 'eve', THURSDAY)).toBe(true);
    expect(eve.fetchUser).toHaveBeenCalledWith('u1');
    expect(eve.dm).toHaveBeenCalledWith('明日 12月25日(金) の主催の担当です。よろしくお願いします！');
    expect(eve.send).not.toHaveBeenCalled();
    const day = client();
    expect(await triggerShiftReminder(day.client, 'day', FRIDAY)).toBe(true);
    expect(day.dm).toHaveBeenCalledWith('今夜 12月25日(金) の主催の担当です。よろしくお願いします！');
  });

  it('DM が届かなければ、運営チャンネルでメンションして知らせる', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    const c = client();
    c.dm.mockRejectedValue(new Error('Cannot send messages to this user'));
    expect(await triggerShiftReminder(c.client, 'eve', THURSDAY)).toBe(true);
    expect(c.fetch).toHaveBeenCalledWith('ch-ops');
    expect(sent(c.send).content).toBe('<@u1> 明日 12月25日(金) の主催の担当です。よろしくお願いします！');
    expect(sent(c.send).allowedMentions).toEqual({ users: ['u1'] });
  });

  it('DM が届かず、送り先のチャンネルを指定していれば、そこへ送る', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    mocks.config.shiftChannelId = 'ch-shift';
    const c = client();
    c.fetchUser.mockRejectedValue(new Error('Unknown User'));
    await triggerShiftReminder(c.client, 'day', FRIDAY);
    expect(c.fetch).toHaveBeenCalledWith('ch-shift');
  });

  it('希望を出しただけの人（承認していない人）には送らない', async () => {
    fakeStore.addOpenDates(['2026-12-25']);
    fakeStore.toggleWish('2026-12-25', 'u1');
    const c = client();
    expect(await triggerShiftReminder(c.client, 'day', FRIDAY)).toBe(false);
    expect(c.dm).not.toHaveBeenCalled();
    expect(c.send).not.toHaveBeenCalled();
  });

  it('開催確認に NO と答えた週は送らず、YES と答えた週は送る', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    mocks.storage.confirmAnswered = true;
    const no = client();
    expect(await triggerShiftReminder(no.client, 'day', FRIDAY)).toBe(false);
    mocks.storage.isScheduled = true;
    expect(await triggerShiftReminder(client().client, 'day', FRIDAY)).toBe(true);
  });

  it('送れなくても例外を外に出さない', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    const c = client();
    c.dm.mockRejectedValue(new Error('Cannot send messages to this user'));
    c.fetch.mockRejectedValue(new Error('Missing Access'));
    expect(await triggerShiftReminder(c.client, 'day', FRIDAY)).toBe(false);
  });
});

describe('担当が決まっていない日の知らせ', () => {
  it('希望が出ていない日はスタッフに、承認を待っている日は運営に知らせて、シフト表を出す', async () => {
    fakeStore.addOpenDates(['2026-12-25', '2027-01-08']);
    fakeStore.toggleWish('2027-01-08', 'u1');
    const c = client();
    expect(await triggerShiftOpenNotice(c.client, MONDAY)).toBe(true);
    const message = sent(c.send);
    const [heading] = message.content.split('\n');
    expect(heading).toContain('<@&role-staff> <@&role-op>');
    expect(heading).toContain('希望がまだ出ていない日: 12月25日(金)');
    expect(heading).toContain('承認を待っている日: 1月8日(金)');
    // 通知するのはロールだけ。表の中の希望者には通知しない
    expect(message.allowedMentions).toEqual({ roles: ['role-staff', 'role-op'] });
    expect(message.components).toHaveLength(1);
    expect(fakeStore.board).toEqual({ channelId: 'ch-ops', messageId: 'msg-notice' });
  });

  it('承認を待っている日だけなら、スタッフには通知しない', async () => {
    fakeStore.addOpenDates(['2026-12-25']);
    fakeStore.toggleWish('2026-12-25', 'u1');
    const c = client();
    await triggerShiftOpenNotice(c.client, MONDAY);
    expect(sent(c.send).allowedMentions).toEqual({ roles: ['role-op'] });
  });

  it('見るのは、募集している直近の日だけ（募集していない日・先の日は知らせない）', async () => {
    fakeStore.addOpenDates(['2026-12-25', '2027-01-08', '2027-01-15']);
    fakeStore.set('2026-12-25', 'u1', 'owner');
    fakeStore.set('2027-01-08', 'u2', 'owner');
    const c = client();
    expect(await triggerShiftOpenNotice(c.client, MONDAY)).toBe(false);
    fakeStore.reset();
    expect(await triggerShiftOpenNotice(c.client, MONDAY)).toBe(false);
    expect(c.send).not.toHaveBeenCalled();
  });
});
