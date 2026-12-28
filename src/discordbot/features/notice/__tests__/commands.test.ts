import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ButtonInteraction, ChatInputCommandInteraction, ModalSubmitInteraction } from 'discord.js';
import type { Notice, NoticeInput } from '../types';

const mocks = vi.hoisted(() => {
  const notices = new Map<string, Notice>();
  return {
    notices,
    store: {
      list: () => [...notices.values()].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '')),
      get: (id: string) => notices.get(id),
      update: (id: string, patch: Partial<Notice>) => {
        const updated = { ...notices.get(id)!, ...patch };
        notices.set(id, updated);
        return updated;
      },
      add: (id: string, input: NoticeInput) => {
        const notice: Notice = { ...input, id, createdAt: 't', status: 'scheduled', results: {} };
        notices.set(id, notice);
        return notice;
      },
      newId: () => 'abc123',
      saveImage: vi.fn(),
    },
    postNotice: vi.fn(),
    config: { operatorRoleId: 'role-op', meetupWeekday: 5, ltDateCandidates: 8 },
  };
});

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../post', () => ({ postNotice: mocks.postNotice }));
vi.mock('../store', () => ({
  noticeStore: mocks.store,
  NOTICE_IMAGE_MAX_BYTES: 5 * 1024 * 1024,
  NoticeImageError: class NoticeImageError extends Error {},
  noticeImageExtension: (type: string | null) => (type === 'image/png' ? 'png' : null),
}));
vi.mock('../../lt/index', () => ({ weightedLength: (text: string) => text.length * 2, X_MAX_WEIGHT: 280 }));

import {
  handleNoticeAddModal,
  handleNoticeCancelButton,
  handleNoticeCommand,
  handleNoticeEditModal,
  handleNoticeRetimeModal,
  handleNoticeRunButton,
  resetPendingNotices,
} from '../commands/notice';
import { noticeFeature } from '../feature';
import { noticeView } from '../view';

type Mock = ReturnType<typeof vi.fn>;
type View = { content: string; components: { toJSON(): { components: { custom_id: string }[] } }[]; files?: unknown[] };

const OPERATOR = ['role-op'];

function addCommand(options: Record<string, unknown>, roles = OPERATOR) {
  return {
    user: { id: 'operator' },
    member: { roles },
    channelId: 'ch-ops',
    options: {
      getSubcommand: () => 'add',
      getString: (name: string) => options[name] ?? null,
      getBoolean: (name: string) => options[name] ?? null,
      getAttachment: (name: string) => options[name] ?? null,
    },
    reply: vi.fn().mockResolvedValue(undefined),
    showModal: vi.fn().mockResolvedValue(undefined),
  } as unknown as ChatInputCommandInteraction & { reply: Mock; showModal: Mock };
}

function modal(fields: Record<string, string>, roles = OPERATOR, fromMessage = false) {
  return {
    user: { id: 'operator' },
    member: { roles },
    fields: { getTextInputValue: (id: string) => fields[id] ?? '' },
    isFromMessage: () => fromMessage,
    reply: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  } as unknown as ModalSubmitInteraction & { reply: Mock; update: Mock; editReply: Mock };
}

function button(roles = OPERATOR) {
  return {
    user: { id: 'operator' },
    member: { roles },
    client: {},
    reply: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    deferUpdate: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
    showModal: vi.fn().mockResolvedValue(undefined),
  } as unknown as ButtonInteraction & { reply: Mock; update: Mock; editReply: Mock; followUp: Mock };
}

function stored(patch: Partial<Notice> = {}): Notice {
  return mocks.store.update('abc123', {
    ...mocks.store.add('abc123', {
      isProd: true,
      at: new Date(2026, 11, 25, 20, 0).toISOString(),
      text: '本文',
      xText: null,
      vrchatTitle: null,
      vrchatText: null,
      targets: ['x', 'discord'],
      mention: true,
      vrchatNotify: true,
      imagePath: null,
      createdBy: 'operator',
      channelId: 'ch-ops',
    }),
    ...patch,
  });
}

const buttonIds = (view: View) => view.components.flatMap(row => row.toJSON().components.map(c => c.custom_id));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notices.clear();
  resetPendingNotices();
  vi.useFakeTimers();
  // 2026-12-21 は月曜
  vi.setSystemTime(new Date(2026, 11, 21, 10, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('/notice add', () => {
  it('日時と出し先を選ぶと文面の入力欄を開き、送ると予約して内容の確認を出す', async () => {
    const command = addCommand({ when: '12/25 20:00', x: true, discord: true, production: true });
    await handleNoticeCommand(command);
    expect(command.showModal).toHaveBeenCalledTimes(1);

    const submit = modal({ text: '年末のお知らせ', x_text: '', vrchat_title: '' });
    await handleNoticeAddModal(submit);

    expect(mocks.notices.get('abc123')).toMatchObject({
      isProd: true,
      at: new Date(2026, 11, 25, 20, 0).toISOString(),
      text: '年末のお知らせ',
      xText: null,
      targets: ['x', 'discord'],
      mention: true,
      vrchatNotify: true,
      imagePath: null,
      createdBy: 'operator',
      channelId: 'ch-ops',
      status: 'scheduled',
    });
    const view = submit.editReply.mock.calls[0]![0] as View;
    expect(view.content).toContain('✅ 告知を予約しました。12月25日(金) 20:00 に自動で出します。');
    expect(view.content).toContain('🚀本番');
    expect(buttonIds(view)).toEqual(['notice:edit:abc123', 'notice:retime:abc123', 'notice:cancel:abc123']);
  });

  it('指定しなければテストとして予約する', async () => {
    await handleNoticeCommand(addCommand({ when: '12/25 20:00', discord: true }));
    await handleNoticeAddModal(modal({ text: '本文' }));
    expect(mocks.notices.get('abc123')?.isProd).toBe(false);
  });

  it('画像を付けたら保存して、内容の確認にも付ける', async () => {
    mocks.store.saveImage.mockResolvedValue(__filename);
    await handleNoticeCommand(addCommand({
      when: '12/25 20:00',
      discord: true,
      image: { contentType: 'image/png', size: 1000, url: 'https://cdn.example/a.png' },
    }));
    const submit = modal({ text: '本文' });
    await handleNoticeAddModal(submit);
    expect(mocks.store.saveImage).toHaveBeenCalledWith('abc123', 'https://cdn.example/a.png');
    expect(mocks.notices.get('abc123')?.imagePath).toBe(__filename);
    expect((submit.editReply.mock.calls[0]![0] as View).files).toHaveLength(1);
  });

  it('読めない日時・過ぎた日時・出し先なし・画像でない添付は、入力欄を開かずに断る', async () => {
    for (const options of [
      { when: 'あした', discord: true },
      { when: '2026-12-20 20:00', discord: true },
      { when: '12/25 20:00' },
      { when: '12/25 20:00', discord: true, image: { contentType: 'application/pdf', size: 10, url: 'u' } },
      { when: '12/25 20:00', discord: true, image: { contentType: 'image/png', size: 6 * 1024 * 1024, url: 'u' } },
    ]) {
      const command = addCommand(options);
      await handleNoticeCommand(command);
      expect(command.showModal).not.toHaveBeenCalled();
      expect(command.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
    }
  });

  it('運営ロールがない人には使わせない', async () => {
    const command = addCommand({ when: '12/25 20:00', discord: true }, ['other']);
    await handleNoticeCommand(command);
    expect(command.showModal).not.toHaveBeenCalled();
  });

  it('X に出すには長すぎる文面は予約せず、書いた本文を返す', async () => {
    await handleNoticeCommand(addCommand({ when: '12/25 20:00', x: true }));
    const submit = modal({ text: 'あ'.repeat(141) });
    await handleNoticeAddModal(submit);
    expect(mocks.notices.size).toBe(0);
    expect((submit.reply.mock.calls[0]![0] as { content: string }).content).toContain('X に出す文面が長すぎます');
  });

  it('控えが無い入力欄（Bot の再起動後など）は、やり直しを頼む', async () => {
    const submit = modal({ text: '本文' });
    await handleNoticeAddModal(submit);
    expect(mocks.notices.size).toBe(0);
    expect(submit.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });
});

describe('内容の確認のボタン', () => {
  it('文面を直すと、予約とメッセージの両方が変わる', async () => {
    stored();
    const submit = modal({ text: '直した本文', x_text: '短い本文' }, OPERATOR, true);
    await handleNoticeEditModal(submit, ['abc123']);
    expect(mocks.notices.get('abc123')).toMatchObject({ text: '直した本文', xText: '短い本文' });
    expect((submit.update.mock.calls[0]![0] as View).content).toContain('> 直した本文');
  });

  it('直した文面に問題があれば、元のままにする', async () => {
    stored();
    const submit = modal({ text: 'あ'.repeat(141) }, OPERATOR, true);
    await handleNoticeEditModal(submit, ['abc123']);
    expect(mocks.notices.get('abc123')?.text).toBe('本文');
    expect(submit.update).not.toHaveBeenCalled();
  });

  it('日時を変えられる。過ぎた日時・読めない日時なら元のままにする', async () => {
    stored();
    await handleNoticeRetimeModal(modal({ when: '12/26 21:30' }, OPERATOR, true), ['abc123']);
    expect(mocks.notices.get('abc123')?.at).toBe(new Date(2026, 11, 26, 21, 30).toISOString());

    for (const when of ['2026-12-20 10:00', 'らいしゅう']) {
      const submit = modal({ when }, OPERATOR, true);
      await handleNoticeRetimeModal(submit, ['abc123']);
      expect(submit.update).not.toHaveBeenCalled();
    }
    expect(mocks.notices.get('abc123')?.at).toBe(new Date(2026, 11, 26, 21, 30).toISOString());
  });

  it('取り消すと、取り消し済みになってボタンが消える', async () => {
    stored();
    const i = button();
    await handleNoticeCancelButton(i, ['abc123']);
    expect(mocks.notices.get('abc123')?.status).toBe('cancelled');
    expect(buttonIds(i.update.mock.calls[0]![0] as View)).toEqual([]);
  });

  it('出し終わった告知は、直すことも取り消すこともできない', async () => {
    stored({ status: 'done' });
    const cancel = button();
    await handleNoticeCancelButton(cancel, ['abc123']);
    const edit = modal({ text: '直した本文' }, OPERATOR, true);
    await handleNoticeEditModal(edit, ['abc123']);
    expect(mocks.notices.get('abc123')).toMatchObject({ status: 'done', text: '本文' });
    expect(cancel.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });

  it('運営ロールがない人のボタンは受け付けない', async () => {
    stored();
    await handleNoticeCancelButton(button(['other']), ['abc123']);
    expect(mocks.notices.get('abc123')?.status).toBe('scheduled');
  });

  it('「残りを今すぐ出す」は、出せなかった告知・時刻を過ぎた告知だけで動く', async () => {
    stored({ status: 'failed' });
    mocks.postNotice.mockResolvedValue({ notice: { ...mocks.notices.get('abc123')!, status: 'done' }, lines: ['✅ X: url'] });
    const run = button();
    await handleNoticeRunButton(run, ['abc123']);
    expect(mocks.postNotice).toHaveBeenCalledWith(run.client, 'abc123', ['x', 'discord']);
    expect((run.followUp.mock.calls[0]![0] as { content: string }).content).toContain('✅ 告知を出しました。');

    stored({ status: 'scheduled' });
    await handleNoticeRunButton(button(), ['abc123']);
    expect(mocks.postNotice).toHaveBeenCalledTimes(1);
  });
});

describe('/notice list・show', () => {
  const command = (sub: string, id = '') => ({
    user: { id: 'operator' },
    member: { roles: OPERATOR },
    options: { getSubcommand: () => sub, getString: () => id },
    reply: vi.fn().mockResolvedValue(undefined),
  }) as unknown as ChatInputCommandInteraction & { reply: Mock };

  it('list は予約中と出せなかった告知を並べ、出し終わったものは出さない', async () => {
    stored();
    mocks.store.add('done01', { ...mocks.notices.get('abc123')!, text: '出し終わった告知' });
    mocks.store.update('done01', { status: 'done' });
    const i = command('list');
    await handleNoticeCommand(i);
    const content = (i.reply.mock.calls[0]![0] as { content: string }).content;
    expect(content).toContain('`abc123` 12月25日(金) 20:00');
    expect(content).not.toContain('done01');
  });

  it('show は内容とボタンを出し、無い ID は断る', async () => {
    stored();
    const shown = command('show', 'abc123');
    await handleNoticeCommand(shown);
    expect(buttonIds(shown.reply.mock.calls[0]![0] as View)).toHaveLength(3);
    const missing = command('show', 'zzzzzz');
    await handleNoticeCommand(missing);
    expect(missing.reply.mock.calls[0]![0]).toMatchObject({ ephemeral: true });
  });
});

// 機能のコマンドやボタンの一覧から、登録が漏れていないか
describe('noticeFeature', () => {
  it('/notice と、内容の確認のボタン・入力欄をそろえて持つ', () => {
    expect(noticeFeature.commands?.map(c => c.definition.name)).toEqual(['notice']);
    expect(Object.keys(noticeFeature.buttons ?? {}).sort()).toEqual(['notice:cancel', 'notice:edit', 'notice:retime', 'notice:run']);
    expect(Object.keys(noticeFeature.modals ?? {}).sort()).toEqual(['notice:add-modal', 'notice:edit-modal', 'notice:retime-modal']);
    expect(noticeFeature.onReady).toBeTypeOf('function');
    expect(noticeFeature.web).toBeTypeOf('function');
  });
});

describe('出し先ごとに日時を分けた告知', () => {
  it('日時を変えるボタンは出さず、古い確認から押されても管理画面に案内する', async () => {
    const notice = stored({ atByTarget: { discord: new Date(2026, 11, 25, 21, 0).toISOString() } });
    expect(buttonIds(noticeView(notice) as unknown as View)).toEqual(['notice:edit:abc123', 'notice:cancel:abc123']);
    const press = modal({ when: '2099-12-25 20:00' });
    await handleNoticeRetimeModal(press, ['abc123']);
    expect((press.reply.mock.calls[0]![0] as { content: string }).content).toContain('管理画面');
    expect(mocks.notices.get('abc123')).toEqual(notice);
  });
});
