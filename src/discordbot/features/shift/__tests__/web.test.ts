import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { Client } from 'discord.js';

const mocks = vi.hoisted(() => ({
  config: {
    adminWebPort: 0,
    adminWebAllowedLogins: 'owner@example.com',
    staffRoleId: 'role-staff',
    operatorRoleId: 'role-op',
    shiftChannelId: '',
    operationsChannelId: 'ch-ops',
    shiftWeeks: 6,
    meetupWeekday: 5,
    ltDateCandidates: 8,
  },
}));

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../store', async () => ({ shiftStore: (await import('./fake-store')).fakeStore }));

import { createAdminWebServer } from '../../../shared/admin-web';
import { formatMeetupDate } from '../../../shared/meetup-dates';
import { shiftWebHandler } from '../web';
import { fakeStore } from './fake-store';

// 実際に待ち受けて確かめるので、時計は止めない。日付は、いつ動かしても先になる日にする
const D1 = '2099-01-02';
const D2 = '2099-01-09';

const edit = vi.fn().mockResolvedValue(undefined);
const send = vi.fn().mockResolvedValue({ id: 'msg-new' });
const fetchMessage = vi.fn().mockResolvedValue({ content: '<@&role-staff> 📅 見出し\n・前の内容', edit });
const fetchChannel = vi.fn().mockResolvedValue({ id: 'ch-ops', send, messages: { fetch: fetchMessage } });
const dm = vi.fn().mockResolvedValue({ id: 'msg-dm' });
const fetchUser = vi.fn().mockResolvedValue({ send: dm });
const client = { channels: { fetch: fetchChannel }, users: { fetch: fetchUser } } as unknown as Client;

let server: Server;
let base: string;

const OWNER = { 'Tailscale-User-Login': 'owner@example.com' };
const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { ...OWNER, 'X-Admin-Web': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

type State = { dates: { date: string; label: string; open: boolean; host: { id: string; name: string } | null; wishes: { id: string; name: string }[] }[]; warning?: string | null };

beforeAll(async () => {
  server = createAdminWebServer(client, [shiftWebHandler]);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

beforeEach(() => {
  vi.clearAllMocks();
  fakeStore.reset();
});

describe('画面と今の状態', () => {
  it('許可した人だけが、画面と状態を見られる', async () => {
    expect((await fetch(`${base}shift`)).status).toBe(403);
    const page = await fetch(`${base}shift`, { headers: OWNER });
    expect(await page.text()).toContain('<title>主催のシフト</title>');
  });

  it('今日以降の日ごとに、募集しているか・担当・希望者（名前つき）を返す', async () => {
    fakeStore.addOpenDates([D1, '2020-01-03']);
    fakeStore.toggleWish(D1, 'u1');
    fakeStore.toggleWish(D1, 'u2');
    fakeStore.rememberName('u1', 'ありす');
    fakeStore.set(D2, 'u2', 'owner');
    const state = await (await fetch(`${base}api/shift`, { headers: OWNER })).json() as State & { weekday: number; defaultCount: number };
    expect(state.dates).toEqual([
      { date: D1, label: formatMeetupDate(D1), open: true, host: null, wishes: [{ id: 'u1', name: 'ありす' }, { id: 'u2', name: 'u2' }] },
      { date: D2, label: formatMeetupDate(D2), open: false, host: { id: 'u2', name: 'u2' }, wishes: [] },
    ]);
    expect(state).toMatchObject({ weekday: 5, defaultCount: 6 });
  });

  it('書き換えは、画面の JavaScript が付けるヘッダーが無ければ断る', async () => {
    const res = await fetch(`${base}api/shift/recruit`, { method: 'POST', headers: { ...OWNER, 'Content-Type': 'application/json' }, body: JSON.stringify({ dates: [D1] }) });
    expect(res.status).toBe(403);
    expect(fakeStore.openDates()).toEqual([]);
  });
});

describe('希望を募集する', () => {
  it('選んだ日を募集中にして、スタッフのロールにメンションしたシフト表を Discord に出す', async () => {
    const res = await post('api/shift/recruit', { dates: [D2, D1], mention: true });
    expect(res.status).toBe(200);
    expect(fakeStore.openDates()).toEqual([D1, D2]);
    expect(fetchChannel).toHaveBeenCalledWith('ch-ops');
    const message = send.mock.calls[0]![0] as { content: string; components: unknown[]; allowedMentions: unknown };
    expect(message.content.split('\n')[0]).toBe(`<@&role-staff> 📅 主催のシフトの希望を募集します（${formatMeetupDate(D1)}〜${formatMeetupDate(D2)}）。入れる日のボタンを押してください。`);
    expect(message.allowedMentions).toEqual({ roles: ['role-staff'] });
    expect(message.components).toHaveLength(1);
    expect(fakeStore.board).toEqual({ channelId: 'ch-ops', messageId: 'msg-new' });
  });

  it('メンションを外せる', async () => {
    await post('api/shift/recruit', { dates: [D1], mention: false });
    const message = send.mock.calls[0]![0] as { content: string; allowedMentions: unknown };
    expect(message.content.startsWith('📅')).toBe(true);
    expect(message.allowedMentions).toEqual({ roles: [] });
  });

  it('日が無い・過ぎた日・読めない日・ボタンの数を超える募集は断る', async () => {
    const many = Array.from({ length: 26 }, (_, i) => `2099-02-${String(i + 1).padStart(2, '0')}`);
    for (const dates of [[], ['2020-01-03'], ['あした'], many]) {
      expect((await post('api/shift/recruit', { dates })).status, JSON.stringify(dates).slice(0, 30)).toBe(400);
    }
    expect(fakeStore.openDates()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('担当を承認する', () => {
  beforeEach(() => {
    fakeStore.addOpenDates([D1]);
    fakeStore.toggleWish(D1, 'u1');
    fakeStore.toggleWish(D1, 'u2');
    fakeStore.board = { channelId: 'ch-ops', messageId: 'msg-board' };
  });

  it('希望者を担当に決めると、本人に DM で知らせて、出してあるシフト表を描き直す', async () => {
    const res = await post('api/shift/approve', { date: D1, userId: 'u1' });
    const state = await res.json() as State;
    expect(fakeStore.get(D1)).toMatchObject({ userId: 'u1', assignedBy: 'owner@example.com' });
    expect(state.dates[0]!.host).toEqual({ id: 'u1', name: 'u1' });
    expect(state.warning).toBeNull();
    expect(fetchUser).toHaveBeenCalledWith('u1');
    expect(dm).toHaveBeenCalledWith(`✅ ${formatMeetupDate(D1)} の主催の担当に決まりました。よろしくお願いします！`);
    expect(send).not.toHaveBeenCalled();
    expect(fetchMessage).toHaveBeenCalledWith('msg-board');
    const edited = edit.mock.calls[0]![0] as { content: string };
    expect(edited.content.split('\n')[0]).toBe('<@&role-staff> 📅 見出し');
    expect(edited.content).toContain('担当: <@u1>');
  });

  it('ほかの希望者に入れ替えると、新しい担当と、外れた人の両方に DM で知らせる', async () => {
    await post('api/shift/approve', { date: D1, userId: 'u1' });
    vi.clearAllMocks();
    await post('api/shift/approve', { date: D1, userId: 'u2' });
    expect(fakeStore.get(D1)?.userId).toBe('u2');
    expect(fetchUser.mock.calls.map(call => call[0])).toEqual(['u2', 'u1']);
    expect(dm.mock.calls[0]![0]).toContain('の主催の担当に決まりました');
    expect(dm.mock.calls[1]![0]).toBe(`ℹ️ ${formatMeetupDate(D1)} の主催の担当は、ほかの方に入れ替わりました。`);
  });

  it('DM が届かなければ、シフトのチャンネルでメンションして知らせ、画面にそのことを返す', async () => {
    fakeStore.rememberName('u1', 'ありす');
    dm.mockRejectedValueOnce(new Error('Cannot send messages to this user'));
    const state = await (await post('api/shift/approve', { date: D1, userId: 'u1' })).json() as State;
    expect(send.mock.calls[0]![0]).toMatchObject({
      content: `<@u1> ✅ ${formatMeetupDate(D1)} の主催の担当に決まりました。よろしくお願いします！`,
      allowedMentions: { users: ['u1'] },
    });
    expect(state.warning).toBe('ありす さんに DM を送れなかったので、シフトのチャンネルで知らせました。');
  });

  it('希望を出していない人は承認できない', async () => {
    expect((await post('api/shift/approve', { date: D1, userId: 'u9' })).status).toBe(400);
    expect(fakeStore.get(D1)).toBeUndefined();
    expect(dm).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('Discord に知らせられなくても担当は決まり、画面に理由を返す', async () => {
    dm.mockRejectedValueOnce(new Error('Cannot send messages to this user'));
    send.mockRejectedValueOnce(new Error('Missing Access'));
    const state = await (await post('api/shift/approve', { date: D1, userId: 'u1' })).json() as State;
    expect(fakeStore.get(D1)?.userId).toBe('u1');
    expect(state.warning).toContain('Missing Access');
  });

  it('担当を外すと本人に知らせ、希望は残る', async () => {
    fakeStore.set(D1, 'u1', 'owner');
    expect((await post('api/shift/unapprove', { date: D1 })).status).toBe(200);
    expect(fakeStore.get(D1)).toBeUndefined();
    expect(fakeStore.wishesOn(D1)).toEqual(['u1', 'u2']);
    expect(fetchUser).toHaveBeenCalledWith('u1');
    expect(dm).toHaveBeenCalledWith(`ℹ️ ${formatMeetupDate(D1)} の主催の担当から外れました。`);
    expect((await post('api/shift/unapprove', { date: D1 })).status).toBe(400);
  });

  it('その日の募集をやめると、シフト表から外れる（希望は残る）', async () => {
    expect((await post('api/shift/close', { date: D1 })).status).toBe(200);
    expect(fakeStore.isOpen(D1)).toBe(false);
    expect(fakeStore.wishesOn(D1)).toEqual(['u1', 'u2']);
    expect(edit).toHaveBeenCalledTimes(1);
    expect((await post('api/shift/close', { date: D1 })).status).toBe(400);
  });
});

describe('名前の控えが無い人', () => {
  it('Discord から名前を引いて控える（サーバーでの表示名。サーバーにいなければアカウントの名前）', async () => {
    const members = vi.fn(async (id: string) => {
      if (id === 'old-host') return { displayName: 'まえからの担当' };
      throw new Error('Unknown Member');
    });
    const users = vi.fn(async (id: string) => {
      if (id === 'left-server') return { globalName: null, username: 'left_user' };
      throw new Error('Unknown User');
    });
    Object.assign(client, { guilds: { fetch: vi.fn().mockResolvedValue({ members: { fetch: members } }) }, users: { fetch: users } });
    fakeStore.set(D1, 'old-host', 'old-host');
    fakeStore.addOpenDates([D2]);
    fakeStore.toggleWish(D2, 'left-server');
    fakeStore.toggleWish(D2, 'gone');
    fakeStore.toggleWish(D2, 'u1');
    fakeStore.rememberName('u1', 'ありす');

    const load = async () => (await (await fetch(`${base}api/shift`, { headers: OWNER })).json() as State).dates;
    const dates = await load();
    expect(dates[0]!.host).toEqual({ id: 'old-host', name: 'まえからの担当' });
    expect(dates[1]!.wishes).toEqual([
      { id: 'left-server', name: 'left_user' },
      { id: 'gone', name: 'gone' },
      { id: 'u1', name: 'ありす' },
    ]);
    expect(fakeStore.nameOf('old-host')).toBe('まえからの担当');

    // 控えた人と、引けなかった人は、次からは引きにいかない
    await load();
    expect(members).toHaveBeenCalledTimes(3);
    expect(users).toHaveBeenCalledTimes(2);
  });
});
