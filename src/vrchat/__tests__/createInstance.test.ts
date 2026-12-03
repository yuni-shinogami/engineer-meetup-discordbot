import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  createGroupPlusInstance: vi.fn(),
  inviteSelf: vi.fn(),
  saveLatest: vi.fn(),
  inviteWithFriendCheck: vi.fn(),
  order: [] as string[],
}));

vi.mock('../api/instance', () => ({
  createGroupPlusInstance: mocks.createGroupPlusInstance,
  inviteSelf: mocks.inviteSelf,
}));
vi.mock('../internal/state', () => ({
  saveLatest: mocks.saveLatest,
  latestFileName: (isProd: boolean) => (isProd ? 'latest.json' : 'latest-test.json'),
}));
vi.mock('../actions/invite', () => ({ inviteWithFriendCheck: mocks.inviteWithFriendCheck }));
vi.mock('../session', () => ({
  AuthError: class AuthError extends Error {},
  withSession: async (fn: (session: unknown) => Promise<unknown>) =>
    fn({ client: {}, user: { userId: 'usr_main', displayName: 'メイン' } }),
}));

import { createInstance, inviteToInstance } from '../createInstance';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.order.length = 0;

  process.env.WORLD_ID = 'wrld_1';
  process.env.GROUP_ID = 'grp_1';
  process.env.VRC_SUB_USER_ID = 'usr_sub';
  delete process.env.INSTANCE_QUEUE;
  delete process.env.INSTANCE_REGION;

  mocks.createGroupPlusInstance.mockResolvedValue({
    location: 'wrld_1:12345~group(grp_1)', instanceId: '12345', shortName: 'abcd',
  });
  mocks.saveLatest.mockImplementation(() => {
    mocks.order.push('saveLatest');
    return { invite_url: 'https://vrchat.com/i/abcd' };
  });
  mocks.inviteSelf.mockImplementation(async () => { mocks.order.push('inviteSelf'); });
  mocks.inviteWithFriendCheck.mockImplementation(async (_c: unknown, target: { userId: string; label: string }) => {
    mocks.order.push(`invite:${target.userId}`);
    return { ...target, status: 'sent' };
  });
});

describe('createInstance', () => {
  it('既定では順番待ちを有効にしてインスタンスを作る', async () => {
    await createInstance(true, '/state');
    expect(mocks.createGroupPlusInstance).toHaveBeenCalledWith({}, 'wrld_1', 'grp_1', 'jp', true);
  });

  it('INSTANCE_QUEUE=false なら順番待ちを無効にする', async () => {
    process.env.INSTANCE_QUEUE = 'false';
    await createInstance(true, '/state');
    expect(mocks.createGroupPlusInstance).toHaveBeenCalledWith({}, 'wrld_1', 'grp_1', 'jp', false);
  });

  it('サブアカウントと追加の招待先に招待する', async () => {
    const result = await createInstance(true, '/state', {
      extraInvites: [{ userId: 'usr_operator', label: 'あなた' }],
    });

    expect(result.inviteUrl).toBe('https://vrchat.com/i/abcd');
    expect(result.invites.map(i => i.userId)).toEqual(['usr_sub', 'usr_operator']);
  });

  // 招待で落ちて state が残らないと、インスタンスは立っているのに /post-announcement が
  // 「未作成」で失敗する。保存は招待より先でなければならない
  it('テストのインスタンスは本番とは別のファイルに控える', async () => {
    await createInstance(true, '/state', {});
    await createInstance(false, '/state', {});

    expect(mocks.saveLatest.mock.calls.map(call => call[0])).toEqual(['/state/latest.json', '/state/latest-test.json']);
  });

  it('招待より先に state を保存する', async () => {
    await createInstance(true, '/state', {
      extraInvites: [{ userId: 'usr_operator', label: 'あなた' }],
    });

    expect(mocks.order[0]).toBe('saveLatest');
    expect(mocks.order).toEqual(['saveLatest', 'inviteSelf', 'invite:usr_sub', 'invite:usr_operator']);
  });

  it('self-invite が失敗しても state と招待URLは返る', async () => {
    mocks.inviteSelf.mockRejectedValue(new Error('self-invite 失敗 (500)'));

    const result = await createInstance(true, '/state', {});

    expect(result.inviteUrl).toBe('https://vrchat.com/i/abcd');
    expect(mocks.saveLatest).toHaveBeenCalled();
  });

  it('招待が失敗しても結果として返し、例外にはしない', async () => {
    mocks.inviteWithFriendCheck.mockResolvedValue({
      userId: 'usr_sub', label: 'サブアカウント', status: 'failed', error: '403',
    });

    const result = await createInstance(true, '/state', {});

    expect(result.invites[0]?.status).toBe('failed');
    expect(result.inviteUrl).toBe('https://vrchat.com/i/abcd');
  });

  // 慕狼ゆに本人が実行するケース。自分自身とはフレンドになれないので確認に回してはいけない
  it('メインアカウント自身はフレンド確認に回さず self-invite の結果で報告する', async () => {
    const result = await createInstance(true, '/state', {
      extraInvites: [{ userId: 'usr_main', label: 'あなた' }],
    });

    expect(mocks.inviteWithFriendCheck.mock.calls.map(c => (c[1] as { userId: string }).userId))
      .toEqual(['usr_sub']);
    expect(result.invites).toContainEqual({ userId: 'usr_main', label: 'あなた', status: 'sent' });
  });

  it('メインアカウント自身が担当者のとき、self-invite の失敗をその人の結果として返す', async () => {
    mocks.inviteSelf.mockRejectedValue(new Error('self-invite 失敗 (500)'));

    const result = await createInstance(true, '/state', {
      extraInvites: [{ userId: 'usr_main', label: 'あなた' }],
    });

    const self = result.invites.find(i => i.userId === 'usr_main');
    expect(self?.status).toBe('failed');
    expect(self?.error).toContain('self-invite 失敗');
  });

  it('サブアカウントと同じ相手には二重に送らない', async () => {
    const result = await createInstance(true, '/state', {
      extraInvites: [{ userId: 'usr_sub', label: 'あなた' }],
    });

    expect(result.invites.map(i => i.userId)).toEqual(['usr_sub']);
    expect(result.invites[0]?.label).toBe('サブアカウント');
  });

  it('追加の招待先が無ければサブアカウントだけに送る', async () => {
    const result = await createInstance(true, '/state');

    expect(result.invites.map(i => i.userId)).toEqual(['usr_sub']);
  });
});

describe('inviteToInstance', () => {
  it('ほかの人にはフレンドを確かめてから招待する', async () => {
    const result = await inviteToInstance('wrld_1', '12345', { userId: 'usr_operator', label: 'あなた' });

    expect(mocks.inviteWithFriendCheck).toHaveBeenCalledWith({}, { userId: 'usr_operator', label: 'あなた' }, 'wrld_1', '12345');
    expect(result.status).toBe('sent');
  });

  // 自分自身とはフレンドになれないので、メインアカウント本人には self-invite する
  it('メインアカウント本人には self-invite する', async () => {
    const result = await inviteToInstance('wrld_1', '12345', { userId: 'usr_main', label: 'あなた' });

    expect(mocks.inviteSelf).toHaveBeenCalledWith({}, 'usr_main', 'wrld_1', '12345');
    expect(mocks.inviteWithFriendCheck).not.toHaveBeenCalled();
    expect(result.status).toBe('sent');
  });

  it('self-invite に失敗したら理由を返す', async () => {
    mocks.inviteSelf.mockRejectedValueOnce(new Error('rate limited'));

    const result = await inviteToInstance('wrld_1', '12345', { userId: 'usr_main', label: 'あなた' });

    expect(result).toEqual({ userId: 'usr_main', label: 'あなた', status: 'failed', error: 'rate limited' });
  });
});
