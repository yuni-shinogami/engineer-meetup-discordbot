import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ChatInputCommandInteraction } from 'discord.js';

const mocks = vi.hoisted(() => ({
  createInstance: vi.fn(),
  registerInstance: vi.fn(),
  store: { get: vi.fn() },
  shiftHostOn: vi.fn((): string | null => null),
  storage: {
    lastInviteUrl: null as string | null,
    test: { lastTweetId: null as string | null, preAnnouncePostUrl: null as string | null, lastInviteUrl: null as string | null },
    announcement(isProd: boolean) {
      return isProd ? this : this.test;
    },
  },
  config: {
    vrcStateDir: '/state',
    vrcLauncherSshTarget: '',
    vrcLauncherSshKey: '',
    ltRecorderSshTarget: '',
    ltRecorderSshKey: '',
  },
}));

vi.mock('../../../../config', () => ({ config: mocks.config }));
vi.mock('../../../../storage', () => ({ storage: mocks.storage }));
vi.mock('../../vrc-links', () => ({ vrcLinkStore: mocks.store }));
vi.mock('../../../lt/store', () => ({ ltStore: {} }));
vi.mock('../../../shift/index', () => ({ shiftHostOn: mocks.shiftHostOn }));
vi.mock('../../../../../vrchat/createInstance', () => ({
  createInstance: mocks.createInstance,
  registerInstance: mocks.registerInstance,
  AuthError: class AuthError extends Error {},
}));
vi.mock('../../../../shared/interaction', () => ({
  requireOperatorRole: vi.fn().mockResolvedValue(true),
  formatError: (e: unknown) => `❌ エラーが発生しました: ${e instanceof Error ? e.message : String(e)}`,
}));

import { handleCreateInstanceCommand } from '../create-instance';

const USER_ID = 'usr_d559169b-fee8-4d7c-b78f-2d0924666750';

function interaction(url: string | null = null) {
  return {
    user: { id: 'discord-actor' },
    options: { getBoolean: () => null, getString: () => url },
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatInputCommandInteraction & { editReply: ReturnType<typeof vi.fn> };
}

type Reply = string | { content: string; components: { toJSON(): { components: { custom_id: string }[] } }[] };

function lastReply(i: { editReply: ReturnType<typeof vi.fn> }): Reply {
  const calls = i.editReply.mock.calls;
  return calls[calls.length - 1]![0] as Reply;
}

function reply(i: { editReply: ReturnType<typeof vi.fn> }): string {
  const last = lastReply(i);
  return typeof last === 'string' ? last : last.content;
}

function buttonIds(i: { editReply: ReturnType<typeof vi.fn> }): string[] {
  const last = lastReply(i);
  if (typeof last === 'string') return [];
  return last.components.flatMap(row => row.toJSON().components.map(c => c.custom_id));
}

const LOCATION = 'wrld_585f45ea-c6a6-4ba5-ad6a-188dd822f574:45350~group(grp_5a802e77-a436-491a-9edb-39fca4ff7805)~groupAccessType(plus)~region(jp)';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.config.vrcLauncherSshTarget = '';
  mocks.config.vrcLauncherSshKey = '';
  mocks.config.ltRecorderSshTarget = '';
  mocks.config.ltRecorderSshKey = '';
  mocks.store.get.mockReturnValue(undefined);
  mocks.shiftHostOn.mockReturnValue(null);
  mocks.createInstance.mockResolvedValue({
    inviteUrl: 'https://vrchat.com/i/abcd',
    location: LOCATION,
    invites: [{ userId: 'usr_sub', label: 'サブアカウント', status: 'sent' }],
    queueEnabled: true,
  });
});

describe('待機列', () => {
  it('VRChat が待機列をオンで作ったかを結果に出す', async () => {
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('待機列: ✅ オン');
  });

  it('オフで作られていたら、満員で入れなくなることを知らせる', async () => {
    mocks.createInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/abcd', location: LOCATION, invites: [], queueEnabled: false,
    });
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('待機列: ⚠️ オフ');
  });
});

describe('サブアカウントで入るボタン', () => {
  it('起動先の PC が設定されていればインスタンス名付きのボタンを出す', async () => {
    mocks.config.vrcLauncherSshTarget = 'user@vrchat-pc';
    mocks.config.vrcLauncherSshKey = '/path/to/key';
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(buttonIds(i)).toEqual(['vrc:invite-me:45350', 'vrc:join-sub:45350']);
  });

  it('設定されていなければボタンを出さない', async () => {
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(buttonIds(i)).toEqual(['vrc:invite-me:45350']);
  });
});

describe('LT録画開始ボタン', () => {
  it('録画用の鍵が設定されていれば、入室ボタンの隣に本番かどうか付きの録画開始とラジオ準備を、2 行目に待機場所・ペデスタル・配信開始を出す', async () => {
    mocks.config.vrcLauncherSshTarget = 'user@vrchat-pc';
    mocks.config.vrcLauncherSshKey = '/path/to/key';
    mocks.config.ltRecorderSshTarget = 'user@vrchat-pc';
    mocks.config.ltRecorderSshKey = '/path/to/recorder-key';
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(buttonIds(i)).toEqual([
      'vrc:invite-me:45350', 'vrc:join-sub:45350', 'ltrec:start:45350:0', 'ltrec:radio:45350',
      'ltrec:standby:45350', 'ltrec:pedestal:45350', 'live:start',
    ]);
    // ボタンは 1 行 5 個までなので、サブアカウントを動かすボタンは 2 行目
    const last = lastReply(i);
    expect(typeof last === 'string' ? 0 : last.components.length).toBe(2);
  });
});

describe('handleCreateInstanceCommand', () => {
  it('登録済みなら実行者を招待先に加える', async () => {
    mocks.store.get.mockReturnValue({ vrcUserId: USER_ID, displayName: 'ゆに' });
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(mocks.createInstance).toHaveBeenCalledWith(false, '/state', {
      extraInvites: [{ userId: USER_ID, label: 'あなた' }],
    });
  });

  // 未登録でもインスタンス作成自体は止めない。招待URLは返るので運用は続けられる
  it('未登録でもインスタンスは作成し、登録方法を案内する', async () => {
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(mocks.createInstance).toHaveBeenCalledWith(false, '/state', { extraInvites: [] });
    expect(reply(i)).toContain('https://vrchat.com/i/abcd');
    expect(reply(i)).toContain('/vrc-link set');
  });

  it('テストのインスタンスの招待 URL はテスト用に控え、本番の告知が使う URL は上書きしない', async () => {
    mocks.storage.lastInviteUrl = 'https://vrchat.com/i/prod';
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(mocks.storage.test.lastInviteUrl).toBe('https://vrchat.com/i/abcd');
    expect(mocks.storage.lastInviteUrl).toBe('https://vrchat.com/i/prod');
  });

  it('招待できた相手をまとめて 1 行で報告する', async () => {
    mocks.store.get.mockReturnValue({ vrcUserId: USER_ID, displayName: 'ゆに' });
    mocks.createInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/abcd',
      location: LOCATION,
      invites: [
        { userId: 'usr_sub', label: 'サブアカウント', status: 'sent' },
        { userId: USER_ID, label: 'あなた', status: 'sent' },
      ],
    });
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('📨 招待を送りました: サブアカウント / あなた');
    expect(reply(i)).not.toContain('/vrc-link set');
  });

  it('非フレンドだった相手は申請を送ったことと今回の入り方を案内する', async () => {
    mocks.store.get.mockReturnValue({ vrcUserId: USER_ID, displayName: 'ゆに' });
    mocks.createInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/abcd',
      location: LOCATION,
      invites: [{ userId: USER_ID, label: 'あなた', status: 'friend-request-sent' }],
    });
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('フレンド申請を送りました');
    expect(reply(i)).toContain('招待URLから入室');
  });

  it('承認待ちの相手も案内する', async () => {
    mocks.store.get.mockReturnValue({ vrcUserId: USER_ID, displayName: 'ゆに' });
    mocks.createInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/abcd',
      location: LOCATION,
      invites: [{ userId: USER_ID, label: 'あなた', status: 'pending-approval' }],
    });
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('承認待ち');
  });

  it('招待に失敗しても招待URLは返し、理由を添える', async () => {
    mocks.createInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/abcd',
      location: LOCATION,
      invites: [{ userId: 'usr_sub', label: 'サブアカウント', status: 'failed', error: '403 Forbidden' }],
    });
    const i = interaction();

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('https://vrchat.com/i/abcd');
    expect(reply(i)).toContain('403 Forbidden');
  });
});

describe('URL を指定したとき', () => {
  const URL = 'https://vrchat.com/home/launch?worldId=wrld_1&instanceId=45350';

  beforeEach(() => {
    mocks.registerInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/efgh',
      location: LOCATION,
      invites: [{ userId: 'usr_sub', label: 'サブアカウント', status: 'sent' }],
      queueEnabled: true,
      warnings: [],
    });
  });

  it('インスタンスは作らず、その URL のインスタンスを登録していつものボタンを出す', async () => {
    mocks.config.vrcLauncherSshTarget = 'user@vrchat-pc';
    mocks.config.vrcLauncherSshKey = '/path/to/key';
    const i = interaction(URL);

    await handleCreateInstanceCommand(i);

    expect(mocks.createInstance).not.toHaveBeenCalled();
    expect(mocks.registerInstance).toHaveBeenCalledWith(false, '/state', URL, { extraInvites: [] });
    expect(reply(i)).toContain('インスタンスが登録されました');
    expect(reply(i)).toContain('https://vrchat.com/i/efgh');
    expect(mocks.storage.test.lastInviteUrl).toBe('https://vrchat.com/i/efgh');
    expect(buttonIds(i)).toEqual(['vrc:invite-me:45350', 'vrc:join-sub:45350']);
  });

  it('いつもと違うワールドやグループなら注意を出す', async () => {
    mocks.registerInstance.mockResolvedValue({
      inviteUrl: 'https://vrchat.com/i/efgh', location: LOCATION, invites: [], queueEnabled: true,
      warnings: ['いつものワールド（wrld_1）ではありません: wrld_2'],
    });
    const i = interaction(URL);

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('⚠️ いつものワールド（wrld_1）ではありません: wrld_2');
  });

  it('読めない URL や閉じたインスタンスはエラーを返す', async () => {
    mocks.registerInstance.mockRejectedValue(new Error('このインスタンスは閉じられています'));
    const i = interaction(URL);

    await handleCreateInstanceCommand(i);

    expect(reply(i)).toContain('閉じられています');
  });
});

describe('今日の主催の担当（シフト）への招待', () => {
  function production() {
    const i = interaction();
    (i.options as unknown as { getBoolean: () => boolean }).getBoolean = () => true;
    return i;
  }

  const invitesOf = () => (mocks.createInstance.mock.calls[0]![2] as { extraInvites: unknown[] }).extraInvites;

  it('本番では、VRChat アカウントを登録している担当にも招待を送る', async () => {
    mocks.shiftHostOn.mockReturnValue('discord-host');
    mocks.store.get.mockImplementation((id: string) => (id === 'discord-host' ? { vrcUserId: USER_ID } : undefined));

    await handleCreateInstanceCommand(production());

    expect(invitesOf()).toEqual([{ userId: USER_ID, label: '今日の主催の担当' }]);
  });

  it('担当が VRChat アカウントを登録していなければ、招待できなかったと知らせる', async () => {
    mocks.shiftHostOn.mockReturnValue('discord-host');
    const i = production();

    await handleCreateInstanceCommand(i);

    expect(invitesOf()).toEqual([]);
    expect(reply(i)).toContain('今日の主催の担当 <@discord-host> さんは VRChat アカウントが未登録');
  });

  it('作った本人が担当なら、招待は本人への 1 通だけにする', async () => {
    mocks.shiftHostOn.mockReturnValue('discord-actor');
    mocks.store.get.mockReturnValue({ vrcUserId: USER_ID });

    await handleCreateInstanceCommand(production());

    expect(invitesOf()).toEqual([{ userId: USER_ID, label: 'あなた' }]);
  });

  it('テストモードでは担当に招待を送らない', async () => {
    mocks.shiftHostOn.mockReturnValue('discord-host');
    mocks.store.get.mockImplementation((id: string) => (id === 'discord-host' ? { vrcUserId: USER_ID } : undefined));

    await handleCreateInstanceCommand(interaction());

    expect(mocks.shiftHostOn).not.toHaveBeenCalled();
    expect(invitesOf()).toEqual([]);
  });
});
