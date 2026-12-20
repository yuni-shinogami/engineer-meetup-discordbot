import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ButtonInteraction, ChatInputCommandInteraction } from 'discord.js';

const mocks = vi.hoisted(() => ({
  config: {
    staffRoleId: 'role-staff',
    operatorRoleId: 'role-op',
    meetupWeekday: 5,
    ltDateCandidates: 8,
    shiftChannelId: '',
    operationsChannelId: 'ch-ops',
  },
}));

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../store', async () => ({ shiftStore: (await import('./fake-store')).fakeStore }));

import { handleShiftCommand, handleShiftToggleButton, resolveShiftDate } from '../commands/shift';
import { memberIsStaff, shiftBoard, shiftHostOn } from '../shift';
import { fakeStore } from './fake-store';

type Board = { content: string; components: { toJSON(): { components: { custom_id: string; label: string; disabled?: boolean }[] } }[] };

const buttons = (board: Board) => board.components.flatMap(row => row.toJSON().components);
const labels = (board: Board) => buttons(board).map(b => b.label);

function button(userId: string, roles: string[], heading = '<@&role-staff> 📅 募集の見出し') {
  return {
    user: { id: userId, globalName: `${userId} の名前`, username: userId },
    member: { roles },
    message: { content: `${heading}\n・前の内容` },
    reply: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
  } as unknown as ButtonInteraction & { reply: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
}

function command(sub: string, roles: string[], options: { date?: string; user?: string; userRoles?: string[] } = {}) {
  return {
    user: { id: 'operator' },
    member: { roles },
    client: { channels: { fetch: vi.fn() } },
    options: {
      getSubcommand: () => sub,
      getString: () => options.date ?? '',
      getUser: () => ({ id: options.user ?? '', globalName: `${options.user} の名前`, username: options.user ?? '' }),
      getMember: () => ({ roles: options.userRoles ?? [] }),
    },
    reply: vi.fn().mockResolvedValue({ channelId: 'ch-here', id: 'msg-board' }),
  } as unknown as ChatInputCommandInteraction & { reply: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  fakeStore.reset();
  mocks.config.staffRoleId = 'role-staff';
  vi.useFakeTimers();
  // 2026-12-21 は月曜
  vi.setSystemTime(new Date(2026, 11, 21, 10, 0));
  fakeStore.addOpenDates(['2026-12-25', '2027-01-08', '2027-01-15']);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('スタッフかどうか', () => {
  it('スタッフのロールか運営ロールを持つ人をスタッフとして扱う', () => {
    expect(memberIsStaff({ roles: ['role-staff'] })).toBe(true);
    expect(memberIsStaff({ roles: ['role-op'] })).toBe(true);
    expect(memberIsStaff({ roles: ['other'] })).toBe(false);
    expect(memberIsStaff(null)).toBe(false);
  });

  it('スタッフのロールが未設定なら、運営ロールの人だけをスタッフとして扱う', () => {
    mocks.config.staffRoleId = '';
    expect(memberIsStaff({ roles: ['role-op'] })).toBe(true);
    expect(memberIsStaff({ roles: ['role-staff'] })).toBe(false);
  });
});

describe('シフト表', () => {
  it('募集している日を並べ、担当が決まった日は担当を、ほかの日は希望者を出す', () => {
    fakeStore.toggleWish('2026-12-25', 'u1');
    fakeStore.toggleWish('2026-12-25', 'u2');
    fakeStore.toggleWish('2027-01-08', 'u1');
    fakeStore.set('2027-01-08', 'u1', 'owner');
    const board = shiftBoard() as unknown as Board;
    expect(board.content).toContain('・12月25日(金)　希望: <@u1> <@u2>');
    expect(board.content).toContain('・1月8日(金)　担当: <@u1>');
    expect(board.content).toContain('・1月15日(金)　希望: まだいません');
    expect(labels(board)).toEqual(['12/25 希望（2）', '1/8 決定', '1/15 希望']);
    // 担当が決まった日は、もう押せない
    expect(buttons(board).map(b => Boolean(b.disabled))).toEqual([false, true, false]);
    expect(buttons(board)[0]!.custom_id).toBe('shift:toggle:2026-12-25');
  });

  it('過ぎた日は出さない。募集している日が無ければ、そう出す', () => {
    fakeStore.addOpenDates(['2026-12-18']);
    expect(labels(shiftBoard() as unknown as Board)).toHaveLength(3);
    fakeStore.reset();
    const board = shiftBoard();
    expect(board.content).toContain('いま希望を募集している日程はありません。');
    expect(board.components).toEqual([]);
  });

  it('表を出しても、担当や希望者に通知が飛ばないようにする', () => {
    expect(shiftBoard().allowedMentions).toEqual({ parse: [] });
  });
});

describe('シフト表のボタン', () => {
  it('押すと希望が入り（担当には決まらない）、名前を控えて、見出しを残したまま表を描き直す', async () => {
    const i = button('u1', ['role-staff']);
    await handleShiftToggleButton(i, ['2026-12-25']);
    expect(fakeStore.wishesOn('2026-12-25')).toEqual(['u1']);
    expect(shiftHostOn('2026-12-25')).toBeNull();
    expect(fakeStore.nameOf('u1')).toBe('u1 の名前');
    const updated = i.update.mock.calls[0]![0] as Board;
    expect(updated.content.split('\n')[0]).toBe('<@&role-staff> 📅 募集の見出し');
    expect(updated.content).toContain('・12月25日(金)　希望: <@u1>');
  });

  it('同じ日に何人でも希望を出せ、もう一度押すと自分の希望だけ外れる', async () => {
    await handleShiftToggleButton(button('u1', ['role-staff']), ['2026-12-25']);
    await handleShiftToggleButton(button('u2', ['role-op']), ['2026-12-25']);
    expect(fakeStore.wishesOn('2026-12-25')).toEqual(['u1', 'u2']);
    await handleShiftToggleButton(button('u1', ['role-staff']), ['2026-12-25']);
    expect(fakeStore.wishesOn('2026-12-25')).toEqual(['u2']);
  });

  it('スタッフでない人・募集していない日・過ぎた日は受け付けない', async () => {
    const outsider = button('u3', ['other']);
    await handleShiftToggleButton(outsider, ['2026-12-25']);
    const closed = button('u1', ['role-staff']);
    await handleShiftToggleButton(closed, ['2027-01-22']);
    fakeStore.addOpenDates(['2026-12-18']);
    const past = button('u1', ['role-staff']);
    await handleShiftToggleButton(past, ['2026-12-18']);
    for (const i of [outsider, closed, past]) {
      expect(i.update).not.toHaveBeenCalled();
      expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
    }
    expect(fakeStore.knownDates().every(date => fakeStore.wishesOn(date).length === 0)).toBe(true);
  });

  it('担当が決まった日は、希望を変えられない', async () => {
    fakeStore.toggleWish('2026-12-25', 'u1');
    fakeStore.set('2026-12-25', 'u1', 'owner');
    const i = button('u2', ['role-staff']);
    await handleShiftToggleButton(i, ['2026-12-25']);
    expect(fakeStore.wishesOn('2026-12-25')).toEqual(['u1']);
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });
});

describe('日付の読み取り', () => {
  it('月/日は、今日以降で最初に来るその日にする', () => {
    expect(resolveShiftDate('12/25')).toEqual({ date: '2026-12-25' });
    expect(resolveShiftDate('1/1')).toEqual({ date: '2027-01-01' });
    expect(resolveShiftDate(' 2026-12-25 ')).toEqual({ date: '2026-12-25' });
  });

  it('読めない日付・過ぎた日・開催曜日でない日は断る', () => {
    expect(resolveShiftDate('来週')).toHaveProperty('error');
    expect(resolveShiftDate('2026-12-18')).toHaveProperty('error');
    expect(resolveShiftDate('12/24')).toHaveProperty('error');
  });
});

describe('/shift', () => {
  it('board はスタッフがシフト表を出せ、出した表を最後のシフト表として控える', async () => {
    const i = command('board', ['role-staff']);
    await handleShiftCommand(i);
    expect(labels(i.reply.mock.calls[0]![0] as Board)).toHaveLength(3);
    expect(fakeStore.board).toEqual({ channelId: 'ch-here', messageId: 'msg-board' });
  });

  it('board はスタッフでない人には出さない', async () => {
    const i = command('board', ['other']);
    await handleShiftCommand(i);
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
    expect(fakeStore.board).toBeNull();
  });

  it('set は運営が希望を待たずに担当を決められ、先に決まっていた人と入れ替える', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    const i = command('set', ['role-op'], { date: '12/25', user: 'u2', userRoles: ['role-staff'] });
    await handleShiftCommand(i);
    expect(fakeStore.get('2026-12-25')).toMatchObject({ userId: 'u2', assignedBy: 'operator' });
    expect(fakeStore.nameOf('u2')).toBe('u2 の名前');
    expect((i.reply.mock.calls[0]![0] as { content: string }).content).toContain('<@u1> さんから入れ替え');
  });

  it('set は運営ロールがない人には使わせず、スタッフのロールがない人を担当にしない', async () => {
    await handleShiftCommand(command('set', ['role-staff'], { date: '12/25', user: 'u2', userRoles: ['role-staff'] }));
    await handleShiftCommand(command('set', ['role-op'], { date: '12/25', user: 'u9', userRoles: ['other'] }));
    expect(shiftHostOn('2026-12-25')).toBeNull();
  });

  it('clear は運営がその日の担当を外せる。担当がいない日なら、そう知らせる', async () => {
    fakeStore.set('2026-12-25', 'u1', 'owner');
    await handleShiftCommand(command('clear', ['role-op'], { date: '2026-12-25' }));
    expect(shiftHostOn('2026-12-25')).toBeNull();
    const again = command('clear', ['role-op'], { date: '12/25' });
    await handleShiftCommand(again);
    expect(again.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });
});
