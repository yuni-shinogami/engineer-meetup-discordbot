import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ButtonInteraction, ModalSubmitInteraction } from 'discord.js';

const mocks = vi.hoisted(() => ({
  callRecorder: vi.fn(),
}));

vi.mock('../lt-recorder', () => ({ callRecorder: mocks.callRecorder }));
vi.mock('../../../shared/interaction', () => ({
  requireOperatorRole: vi.fn().mockResolvedValue(true),
  formatError: (e: unknown) => `❌ エラーが発生しました: ${e instanceof Error ? e.message : String(e)}`,
}));

import {
  buildLiveModal,
  handleLiveEndButton,
  handleLiveEndConfirm,
  handleLiveStartButton,
  handleLiveStartModal,
  handleLiveAngleButton,
  handleLiveViewButton,
  liveRows,
  liveStartButton,
} from '../live';

type Reply = { content: string; components?: { toJSON(): { components: { custom_id: string }[] } }[] };

function modal(fields: Record<string, string>) {
  return {
    fields: { getTextInputValue: (id: string) => fields[id] ?? '' },
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  } as unknown as ModalSubmitInteraction & Record<'deferReply' | 'editReply', ReturnType<typeof vi.fn>>;
}

function button(extra: Record<string, unknown> = {}) {
  return {
    message: { id: 'start-message' },
    showModal: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
    deferUpdate: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    ...extra,
  } as unknown as ButtonInteraction & Record<'showModal' | 'reply' | 'update' | 'editReply' | 'deferUpdate' | 'followUp', ReturnType<typeof vi.fn>>;
}

function lastReply(i: { editReply: ReturnType<typeof vi.fn> }): Reply {
  const calls = i.editReply.mock.calls;
  const arg = calls[calls.length - 1]![0] as string | Reply;
  return typeof arg === 'string' ? { content: arg } : arg;
}

function customIds(reply: Reply): string[] {
  return (reply.components ?? []).flatMap(row => row.toJSON().components.map(c => c.custom_id));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('配信開始', () => {
  it('ボタンはインスタンスに結びつかない（OBS のいまのシーンを配信するだけなので）', () => {
    const json = liveStartButton().toJSON() as { custom_id: string; label: string };
    expect(json.custom_id).toBe('live:start');
    expect(json.label).toContain('配信開始');
  });

  it('押すとタイトルを入れるモーダルを出す', async () => {
    const i = button();

    await handleLiveStartButton(i);

    expect(i.showModal).toHaveBeenCalledTimes(1);
    expect(mocks.callRecorder).not.toHaveBeenCalled();
  });

  it('タイトルの初期値は集会名と今日の日付', () => {
    const json = JSON.stringify(buildLiveModal(new Date('2026-12-05T13:00:00Z')).toJSON());
    expect(json).toContain('エンジニア集会 ライブ配信 2026/12/05');
  });

  it('タイトルと説明欄を録画 PC に送り、URL と終了ボタンを返す', async () => {
    mocks.callRecorder.mockResolvedValue({ video_id: 'abc123', scene: 'エンジニア集会アフターラジオ', state: 'live', view: 'slide', angle: 2 });
    const i = modal({ title: 'pixiv コラボ', description: '説明' });

    await handleLiveStartModal(i);

    expect(mocks.callRecorder).toHaveBeenCalledWith('live', { title: 'pixiv コラボ', description: '説明' });
    const reply = lastReply(i);
    expect(reply.content).toContain('ライブ配信を始めました');
    expect(reply.content).toContain('https://youtu.be/abc123');
    expect(reply.content).toContain('エンジニア集会アフターラジオ');
    expect(customIds(reply)).toEqual(['live:view:slide', 'live:view:camera', 'live:angle:1', 'live:angle:2', 'live:angle:3', 'live:end']);
  });

  it('YouTube 側がまだライブになっていなければ、そう伝えたうえで URL と終了ボタンは出す', async () => {
    mocks.callRecorder.mockResolvedValue({ video_id: 'abc123', scene: 'LT録画', state: 'ready' });
    const i = modal({ title: 'テスト' });

    await handleLiveStartModal(i);

    const reply = lastReply(i);
    expect(reply.content).toContain('まだライブになっていません');
    expect(reply.content).toContain('https://youtu.be/abc123');
    expect(customIds(reply)).toEqual(['live:view:slide', 'live:view:camera', 'live:angle:1', 'live:angle:2', 'live:angle:3', 'live:end']);
  });

  it('始められなければ理由を返す', async () => {
    mocks.callRecorder.mockRejectedValue(new Error('OBS がすでに配信中です'));
    const i = modal({ title: 'テスト' });

    await handleLiveStartModal(i);

    expect(lastReply(i).content).toContain('OBS がすでに配信中です');
  });
});

describe('配信終了', () => {
  it('押した本人にだけ確認を出し、開始の報告のメッセージを覚えておく', async () => {
    const i = button();

    await handleLiveEndButton(i);

    const reply = i.reply.mock.calls[0]![0] as Reply & { ephemeral: boolean };
    expect(reply.ephemeral).toBe(true);
    expect(customIds(reply)).toEqual(['live:end-ok:start-message']);
    expect(mocks.callRecorder).not.toHaveBeenCalled();
  });

  it('確認したら配信を止め、開始の報告からボタンを外して終わったことを書き足す', async () => {
    mocks.callRecorder.mockResolvedValue({ video_id: 'abc123', duration: '1:02:03' });
    const started = { content: '🔴 ライブ配信を始めました', edit: vi.fn().mockResolvedValue(undefined) };
    const i = button({ channel: { messages: { fetch: vi.fn().mockResolvedValue(started) } } });

    await handleLiveEndConfirm(i, ['start-message']);

    expect(mocks.callRecorder).toHaveBeenCalledWith('endlive');
    expect(lastReply(i).content).toContain('1:02:03');
    const edited = started.edit.mock.calls[0]![0] as Reply;
    expect(edited.content).toContain('配信を終了しました');
    expect(edited.content).toContain('https://youtu.be/abc123');
    expect(edited.components).toEqual([]);
  });

  it('止められなければ理由を返す', async () => {
    mocks.callRecorder.mockRejectedValue(new Error('OBS は配信していません'));
    const i = button();

    await handleLiveEndConfirm(i, ['start-message']);

    expect(lastReply(i).content).toContain('OBS は配信していません');
  });
});

describe('大きな画面と右上のセルの切り替え', () => {
  type Btn = { custom_id: string; style: number };
  const styles = (rows: { toJSON(): { components: unknown[] } }[]) =>
    rows.map(row => (row.toJSON().components as Btn[]).map(b => [b.custom_id, b.style]));

  it('今出している枠とアングルのボタンを青くする', () => {
    expect(styles(liveRows({ view: 'camera', angle: 3 }))).toEqual([
      [['live:view:slide', 2], ['live:view:camera', 1]],
      [['live:angle:1', 2], ['live:angle:2', 2], ['live:angle:3', 1]],
      [['live:end', 4]],
    ]);
  });

  it('アングルがわからなければ、どのアングルも青くしない', () => {
    expect(styles(liveRows({ view: 'slide', angle: null }))[1]!.every(([, style]) => style === 2)).toBe(true);
  });

  it('配信開始の結果のボタンは、録画 PC が返した今の状態に合わせる', async () => {
    mocks.callRecorder.mockResolvedValue({ video_id: 'abc123', scene: 'ライブ配信', state: 'live', view: 'slide', angle: 2 });
    const i = modal({ title: 'テスト' });

    await handleLiveStartModal(i);

    const reply = lastReply(i) as unknown as { components: { toJSON(): { components: unknown[] } }[] };
    expect(styles(reply.components)[1]).toEqual([['live:angle:1', 2], ['live:angle:2', 1], ['live:angle:3', 2]]);
  });

  it('大きな画面を右上のセルに切り替え、押したメッセージのボタンを録画 PC が返した状態に合わせる', async () => {
    mocks.callRecorder.mockResolvedValue({ view: 'camera', angle: 2 });
    const i = button();

    await handleLiveViewButton(i, ['camera']);

    expect(i.deferUpdate).toHaveBeenCalled();
    expect(mocks.callRecorder).toHaveBeenCalledWith('liveview', { view: 'camera' });
    const edited = i.editReply.mock.calls[0]![0] as { components: { toJSON(): { components: unknown[] } }[] };
    expect(styles(edited.components)[0]).toEqual([['live:view:slide', 2], ['live:view:camera', 1]]);
  });

  it('右上のセルのアングルを数字キーで切り替える', async () => {
    mocks.callRecorder.mockResolvedValue({ view: 'camera', angle: 3 });
    const i = button();

    await handleLiveAngleButton(i, ['3']);

    expect(mocks.callRecorder).toHaveBeenCalledWith('liveview', { angle: 3 });
    const edited = i.editReply.mock.calls[0]![0] as { components: { toJSON(): { components: unknown[] } }[] };
    expect(styles(edited.components)[1]).toEqual([['live:angle:1', 2], ['live:angle:2', 2], ['live:angle:3', 1]]);
  });

  it('知らない枠やアングルは何もしない', async () => {
    const i = button();

    await handleLiveViewButton(i, ['speaker']);
    await handleLiveAngleButton(i, ['9']);

    expect(mocks.callRecorder).not.toHaveBeenCalled();
    expect(i.deferUpdate).not.toHaveBeenCalled();
  });

  it('切り替えられなければ、押した本人にだけ理由を返し、ボタンは変えない', async () => {
    mocks.callRecorder.mockRejectedValue(new Error('ライブ配信のシーンがありません'));
    const i = button();

    await handleLiveViewButton(i, ['camera']);

    expect(i.editReply).not.toHaveBeenCalled();
    expect(i.followUp).toHaveBeenCalledWith(expect.objectContaining({ ephemeral: true, content: expect.stringContaining('ライブ配信のシーンがありません') }));
  });
});
