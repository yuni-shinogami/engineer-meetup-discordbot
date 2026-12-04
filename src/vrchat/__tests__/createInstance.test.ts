import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  createGroupPlusInstance: vi.fn(),
  fetchInstanceStatus: vi.fn(),
  inviteSelf: vi.fn(),
  saveLatest: vi.fn(),
  inviteWithFriendCheck: vi.fn(),
  order: [] as string[],
}));

vi.mock('../api/instance', () => ({
  createGroupPlusInstance: mocks.createGroupPlusInstance,
  fetchInstanceStatus: mocks.fetchInstanceStatus,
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

import { createInstance, inviteToInstance, parseInstanceUrl, registerInstance } from '../createInstance';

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
  mocks.fetchInstanceStatus.mockResolvedValue({
    queueEnabled: true, queueSize: 0, userCount: 3, capacity: 80, closedAt: null, shortName: 'efgh',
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

const WORLD = 'wrld_585f45ea-c6a6-4ba5-ad6a-188dd822f574';
const GROUP = 'grp_5a802e77-a436-491a-9edb-39fca4ff7805';
const INSTANCE = `05182~group(${GROUP})~groupAccessType(public)~region(jp)`;
const LAUNCH_URL = `https://vrchat.com/home/launch?worldId=${WORLD}&instanceId=${INSTANCE}`;

describe('parseInstanceUrl', () => {
  it('Web の launch の URL から location を取り出す', () => {
    expect(parseInstanceUrl(LAUNCH_URL)).toEqual({
      worldId: WORLD, instanceId: INSTANCE, location: `${WORLD}:${INSTANCE}`,
    });
  });

  it('記号がエンコードされていても読める', () => {
    const encoded = `https://vrchat.com/home/launch?worldId=${WORLD}&instanceId=${encodeURIComponent(INSTANCE)}`;
    expect(parseInstanceUrl(encoded).location).toBe(`${WORLD}:${INSTANCE}`);
  });

  it('vrchat://launch の id と location そのものも受け付ける', () => {
    expect(parseInstanceUrl(`vrchat://launch?ref=vrchat.com&id=${WORLD}:${INSTANCE}`).instanceId).toBe(INSTANCE);
    expect(parseInstanceUrl(`  ${WORLD}:${INSTANCE}\n`).worldId).toBe(WORLD);
  });

  it('インスタンスを指していない URL は断る', () => {
    expect(() => parseInstanceUrl(`https://vrchat.com/home/world/${WORLD}`)).toThrow('URL として読めませんでした');
    expect(() => parseInstanceUrl('https://vrchat.com/i/abcd')).toThrow('URL として読めませんでした');
  });
});

describe('registerInstance', () => {
  beforeEach(() => {
    process.env.WORLD_ID = WORLD;
    process.env.GROUP_ID = GROUP;
  });

  it('インスタンスは作らず、URL のインスタンスを確かめて控え、招待する', async () => {
    const result = await registerInstance(true, '/state', LAUNCH_URL, {
      extraInvites: [{ userId: 'usr_operator', label: 'あなた' }],
    });

    expect(mocks.createGroupPlusInstance).not.toHaveBeenCalled();
    expect(mocks.fetchInstanceStatus).toHaveBeenCalledWith({}, `${WORLD}:${INSTANCE}`);
    expect(mocks.saveLatest).toHaveBeenCalledWith('/state/latest.json', {
      worldId: WORLD,
      instanceId: INSTANCE,
      location: `${WORLD}:${INSTANCE}`,
      launchUrl: LAUNCH_URL,
      shortName: 'efgh',
    });
    expect(mocks.order).toEqual(['saveLatest', 'inviteSelf', 'invite:usr_sub', 'invite:usr_operator']);
    expect(result.location).toBe(`${WORLD}:${INSTANCE}`);
    expect(result.queueEnabled).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('テストモードならテスト用のファイルに控える', async () => {
    await registerInstance(false, '/state', LAUNCH_URL);

    expect(mocks.saveLatest.mock.calls[0]?.[0]).toBe('/state/latest-test.json');
  });

  // 閉じたインスタンスを控えると、告知やボタンが入れない場所を指してしまう
  it('閉じられたインスタンスは控えない', async () => {
    mocks.fetchInstanceStatus.mockResolvedValue({
      queueEnabled: true, queueSize: 0, userCount: 0, capacity: 80, closedAt: '2026-12-04T13:00:00Z', shortName: null,
    });

    await expect(registerInstance(true, '/state', LAUNCH_URL)).rejects.toThrow('閉じられています');
    expect(mocks.saveLatest).not.toHaveBeenCalled();
  });

  it('いつもと違うワールド・グループなら、登録はして注意を返す', async () => {
    const other = 'https://vrchat.com/home/launch?worldId=wrld_bf51e60f-f372-48b1-a757-88ba8331d926'
      + '&instanceId=05182~group(grp_fedd644b-a893-4327-9ac5-d97d08a54e94)~groupAccessType(public)~region(jp)';

    const result = await registerInstance(true, '/state', other);

    expect(mocks.saveLatest).toHaveBeenCalled();
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('wrld_bf51e60f');
    expect(result.warnings[1]).toContain('grp_fedd644b');
  });
});
