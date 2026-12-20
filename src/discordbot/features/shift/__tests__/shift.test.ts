import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ButtonInteraction, ChatInputCommandInteraction } from 'discord.js';

const mocks = vi.hoisted(() => ({
  shifts: new Map<string, { userId: string; assignedBy: string; assignedAt: string }>(),
  config: {
    staffRoleId: 'role-staff',
    operatorRoleId: 'role-op',
    shiftWeeks: 3,
    meetupWeekday: 5,
    ltDateCandidates: 8,
  },
}));

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../store', () => ({
  shiftStore: {
    get: (date: string) => mocks.shifts.get(date),
    set: (date: string, userId: string, assignedBy: string) => {
      const shift = { userId, assignedBy, assignedAt: 't' };
      mocks.shifts.set(date, shift);
      return shift;
    },
    clear: (date: string) => mocks.shifts.delete(date),
  },
}));

import { handleShiftCommand, handleShiftToggleButton, resolveShiftDate } from '../commands/shift';
import { memberIsStaff, shiftBoard, shiftHostOn } from '../shift';

type Board = { content: string; components: { toJSON(): { components: { custom_id: string; label: string }[] } }[] };

const labels = (board: Board) => board.components.flatMap(row => row.toJSON().components.map(c => c.label));

function button(userId: string, roles: string[]) {
  return {
    user: { id: userId },
    member: { roles },
    reply: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
  } as unknown as ButtonInteraction & { reply: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
}

function command(sub: string, roles: string[], options: { date?: string; user?: string; userRoles?: string[] } = {}) {
  return {
    user: { id: 'operator' },
    member: { roles },
    options: {
      getSubcommand: () => sub,
      getString: () => options.date ?? '',
      getUser: () => ({ id: options.user ?? '' }),
      getMember: () => ({ roles: options.userRoles ?? [] }),
    },
    reply: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatInputCommandInteraction & { reply: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  mocks.shifts.clear();
  mocks.config.staffRoleId = 'role-staff';
  vi.useFakeTimers();
  // 2026-12-21 は月曜。直近の開催日は 12/25・1/1・1/8
  vi.setSystemTime(new Date(2026, 11, 21, 10, 0));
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
  it('直近の開催日を並べ、担当がいる日は担当を、いない日は未定と出す', () => {
    mocks.shifts.set('2027-01-01', { userId: 'u1', assignedBy: 'u1', assignedAt: 't' });
    const board = shiftBoard() as unknown as Board;
    expect(board.content).toContain('・12月25日(金)　未定');
    expect(board.content).toContain('・1月1日(金)　<@u1>');
    expect(board.content).toContain('・1月8日(金)　未定');
    expect(labels(board)).toEqual(['12/25 入る', '1/1 外れる', '1/8 入る']);
    expect(board.components[0]!.toJSON().components[0]!.custom_id).toBe('shift:toggle:2026-12-25');
  });

  it('表を出しても担当に通知が飛ばないようにする', () => {
    expect(shiftBoard().allowedMentions).toEqual({ parse: [] });
  });
});

describe('シフト表のボタン', () => {
  it('空いている日を押すと自分が入り、表を描き直す', async () => {
    const i = button('u1', ['role-staff']);
    await handleShiftToggleButton(i, ['2026-12-25']);
    expect(shiftHostOn('2026-12-25')).toBe('u1');
    expect((i.update.mock.calls[0]![0] as Board).content).toContain('・12月25日(金)　<@u1>');
  });

  it('自分が入っている日を押すと外れる', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1', assignedBy: 'u1', assignedAt: 't' });
    const i = button('u1', ['role-staff']);
    await handleShiftToggleButton(i, ['2026-12-25']);
    expect(shiftHostOn('2026-12-25')).toBeNull();
    expect(i.update).toHaveBeenCalledTimes(1);
  });

  it('ほかの人が入っている日は変えず、本人にだけ知らせる', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1', assignedBy: 'u1', assignedAt: 't' });
    const i = button('u2', ['role-staff']);
    await handleShiftToggleButton(i, ['2026-12-25']);
    expect(shiftHostOn('2026-12-25')).toBe('u1');
    expect(i.update).not.toHaveBeenCalled();
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });

  it('スタッフでない人は入れない', async () => {
    const i = button('u3', ['other']);
    await handleShiftToggleButton(i, ['2026-12-25']);
    expect(shiftHostOn('2026-12-25')).toBeNull();
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });

  it('過ぎた日のボタン（古いシフト表）は受け付けない', async () => {
    const i = button('u1', ['role-staff']);
    await handleShiftToggleButton(i, ['2026-12-18']);
    expect(shiftHostOn('2026-12-18')).toBeNull();
    expect(i.update).not.toHaveBeenCalled();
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
  it('board はスタッフがシフト表を出せる', async () => {
    const i = command('board', ['role-staff']);
    await handleShiftCommand(i);
    expect(labels(i.reply.mock.calls[0]![0] as Board)).toHaveLength(3);
  });

  it('board はスタッフでない人には出さない', async () => {
    const i = command('board', ['other']);
    await handleShiftCommand(i);
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });

  it('set は運営がスタッフを担当にでき、先に入っていた人と入れ替える', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1', assignedBy: 'u1', assignedAt: 't' });
    const i = command('set', ['role-op'], { date: '12/25', user: 'u2', userRoles: ['role-staff'] });
    await handleShiftCommand(i);
    expect(mocks.shifts.get('2026-12-25')).toMatchObject({ userId: 'u2', assignedBy: 'operator' });
    expect((i.reply.mock.calls[0]![0] as { content: string }).content).toContain('<@u1> さんから入れ替え');
  });

  it('set は運営ロールがない人には使わせない', async () => {
    const i = command('set', ['role-staff'], { date: '12/25', user: 'u2', userRoles: ['role-staff'] });
    await handleShiftCommand(i);
    expect(shiftHostOn('2026-12-25')).toBeNull();
  });

  it('set はスタッフのロールがない人を担当にしない', async () => {
    const i = command('set', ['role-op'], { date: '12/25', user: 'u9', userRoles: ['other'] });
    await handleShiftCommand(i);
    expect(shiftHostOn('2026-12-25')).toBeNull();
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });

  it('clear は運営がその日の担当を外せる', async () => {
    mocks.shifts.set('2026-12-25', { userId: 'u1', assignedBy: 'u1', assignedAt: 't' });
    const i = command('clear', ['role-op'], { date: '2026-12-25' });
    await handleShiftCommand(i);
    expect(shiftHostOn('2026-12-25')).toBeNull();
  });

  it('clear は担当がいない日なら、そう知らせる', async () => {
    const i = command('clear', ['role-op'], { date: '12/25' });
    await handleShiftCommand(i);
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });
});
