import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ButtonInteraction } from 'discord.js';

const mocks = vi.hoisted(() => ({
  storage: {
    isScheduled: false,
    confirmAnswered: false,
    preAnnounceMissed: false,
    preAnnouncePostUrl: null as string | null,
    confirmMessageId: null as string | null,
    slidesPostedFor: null as string | null,
    test: { lastTweetId: null as string | null, preAnnouncePostUrl: null as string | null, lastInviteUrl: null as string | null },
    announcement(isProd: boolean) {
      return isProd ? this : this.test;
    },
  },
  triggerPreAnnounce: vi.fn(async () => {}),
  postSlidesToChannel: vi.fn(async (): Promise<boolean> => true),
  registerOnVrceve: vi.fn(),
  deleteFromVrceve: vi.fn(),
  registerVrcEvent: vi.fn(),
  deleteVrcEvent: vi.fn(),
  registerDiscordEvent: vi.fn(),
  deleteDiscordEvent: vi.fn(),
  config: {
    operationsChannelId: 'ops-channel-id',
    testChannelId: 'test-channel-id',
    canvaAutoPostSlides: false,
  },
}));

vi.mock('../../../../config', () => ({
  config: mocks.config,
}));
vi.mock('../../../../../x/postAnnouncement', () => ({ postAnnouncement: vi.fn() }));
vi.mock('../../../../storage', () => ({ storage: mocks.storage }));
vi.mock('../../weekly', () => ({ triggerPreAnnounce: mocks.triggerPreAnnounce }));
vi.mock('../../../slides/slides', () => ({ postSlidesToChannel: mocks.postSlidesToChannel }));
vi.mock('../../../calendar/discord-event', () => ({
  registerDiscordEvent: mocks.registerDiscordEvent,
  deleteDiscordEvent: mocks.deleteDiscordEvent,
}));
vi.mock('../../../calendar/vrc-event', () => ({
  registerVrcEvent: mocks.registerVrcEvent,
  deleteVrcEvent: mocks.deleteVrcEvent,
}));
vi.mock('../../../calendar/vrceve', () => ({
  registerOnVrceve: mocks.registerOnVrceve,
  deleteFromVrceve: mocks.deleteFromVrceve,
}));
vi.mock('../../../../shared/interaction', () => ({
  requireOperatorRole: vi.fn().mockResolvedValue(true),
  formatError: (e: unknown) => String(e),
}));

import { CONFIRM_MEETUP_NO, CONFIRM_MEETUP_YES } from '../../meetup';
import { handleConfirmMeetupButton, handleLatePreAnnounceButton } from '../confirm-meetup';

type Payload = { content: string; components?: unknown[] };

function buttonInteraction(customId: string, channelId = 'ops-channel-id', messageId = 'msg-now') {
  return {
    customId,
    channelId,
    client: {},
    user: { id: 'user-1' },
    message: { id: messageId, content: '【確認】今週エンジニア集会やる？' },
    update: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  } as unknown as ButtonInteraction & {
    update: ReturnType<typeof vi.fn>;
    editReply: ReturnType<typeof vi.fn>;
    followUp: ReturnType<typeof vi.fn>;
  };
}

function customIds(payload: Payload): string[] {
  return (payload.components ?? []).flatMap(row =>
    (row as { toJSON(): { components: { custom_id: string }[] } }).toJSON().components.map(c => c.custom_id));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.registerOnVrceve.mockResolvedValue(null);
  mocks.deleteFromVrceve.mockResolvedValue(null);
  mocks.registerVrcEvent.mockResolvedValue(null);
  mocks.deleteVrcEvent.mockResolvedValue(null);
  mocks.registerDiscordEvent.mockResolvedValue(null);
  mocks.deleteDiscordEvent.mockResolvedValue(null);
  mocks.triggerPreAnnounce.mockReset();
  Object.assign(mocks.storage, {
    isScheduled: false,
    confirmAnswered: false,
    preAnnounceMissed: false,
    preAnnouncePostUrl: null,
    confirmMessageId: null,
    slidesPostedFor: null,
  });
  mocks.config.canvaAutoPostSlides = false;
  mocks.postSlidesToChannel.mockResolvedValue(true);
});

describe('二重に答えられたとき', () => {
  it('最新ではない開催確認のボタンは受け付けず、今週の状態を変えない', async () => {
    mocks.storage.confirmMessageId = 'msg-now';
    mocks.storage.isScheduled = true;
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO, 'ops-channel-id', 'msg-old');

    await handleConfirmMeetupButton(interaction);

    const payload = interaction.update.mock.calls[0]![0] as Payload;
    expect(payload.content).toContain('古いもの');
    expect(payload.components).toEqual([]);
    expect(mocks.storage.isScheduled).toBe(true);
    expect(mocks.deleteFromVrceve).not.toHaveBeenCalled();
  });

  it('最新の開催確認がまだ覚えられていなければ（デプロイ直後など）、これまでどおり受け付ける', async () => {
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES, 'ops-channel-id', 'msg-any');
    await handleConfirmMeetupButton(interaction);
    expect(mocks.storage.isScheduled).toBe(true);
  });

  it('司会進行スライドは、同じ開催確認で 2 回配らない', async () => {
    mocks.config.canvaAutoPostSlides = true;
    mocks.storage.confirmMessageId = 'msg-now';

    await handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_YES));
    const second = buttonInteraction(CONFIRM_MEETUP_YES);
    await handleConfirmMeetupButton(second);

    expect(mocks.postSlidesToChannel).toHaveBeenCalledTimes(1);
    expect(mocks.storage.slidesPostedFor).toBe('msg-now');
    expect(second.followUp).toHaveBeenCalledWith({ content: expect.stringContaining('配布済み') });
  });

  it('スライドの投稿に失敗したら、次の YES でもう一度配る', async () => {
    mocks.config.canvaAutoPostSlides = true;
    mocks.storage.confirmMessageId = 'msg-now';
    mocks.postSlidesToChannel.mockResolvedValueOnce(false);

    await handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_YES));
    await handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_YES));

    expect(mocks.postSlidesToChannel).toHaveBeenCalledTimes(2);
  });

  it('ほぼ同時に押されても、後の処理は前の処理が終わってから動く', async () => {
    const order: string[] = [];
    let release!: () => void;
    mocks.registerOnVrceve
      .mockImplementationOnce(async () => {
        order.push('1 回目の登録を始めた');
        await new Promise<void>(r => { release = r; });
        order.push('1 回目の登録が終わった');
        return null;
      })
      .mockImplementationOnce(async () => {
        order.push('2 回目の登録を始めた');
        return null;
      });

    const first = handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_YES));
    const second = handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_YES));
    await new Promise(r => setTimeout(r, 0));
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['1 回目の登録を始めた', '1 回目の登録が終わった', '2 回目の登録を始めた']);
  });
});

describe('handleConfirmMeetupButton', () => {
  it('19時前の YES は従来どおり自動投稿を案内し、ボタンを出さない', async () => {
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES);

    await handleConfirmMeetupButton(interaction);

    const payload = interaction.update.mock.calls[0]![0] as Payload;
    expect(payload.content).toContain('木曜19時に事前告知を自動投稿します');
    expect(payload.components).toEqual([]);
    expect(mocks.storage.isScheduled).toBe(true);
    expect(mocks.storage.confirmAnswered).toBe(true);
  });

  it('事前告知の時刻を過ぎてからの YES には投稿ボタンを出す', async () => {
    mocks.storage.preAnnounceMissed = true;
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES);

    await handleConfirmMeetupButton(interaction);

    const payload = interaction.update.mock.calls[0]![0] as Payload;
    expect(payload.content).toContain('事前告知の時刻を過ぎている');
    expect(customIds(payload)).toEqual(['meetup:late-pre-announce:prod']);
  });

  it('テストチャンネルで押された場合はテスト投稿のボタンにする', async () => {
    mocks.storage.preAnnounceMissed = true;
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES, 'test-channel-id');

    await handleConfirmMeetupButton(interaction);

    expect(customIds(interaction.update.mock.calls[0]![0] as Payload))
      .toEqual(['meetup:late-pre-announce:test']);
  });

  it('既に事前告知を投稿済みならボタンを出さない', async () => {
    mocks.storage.preAnnounceMissed = true;
    mocks.storage.preAnnouncePostUrl = 'https://x.com/foo/status/1';
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES);

    await handleConfirmMeetupButton(interaction);

    expect((interaction.update.mock.calls[0]![0] as Payload).components).toEqual([]);
  });

  it('時刻を過ぎていても NO ならボタンを出さない', async () => {
    mocks.storage.preAnnounceMissed = true;
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO);

    await handleConfirmMeetupButton(interaction);

    const payload = interaction.update.mock.calls[0]![0] as Payload;
    expect(payload.content).toContain('今週の自動告知は行いません');
    expect(payload.components).toEqual([]);
    expect(mocks.storage.confirmAnswered).toBe(true);
  });
});

describe('テストチャンネルでの回答', () => {
  it('NO を押しても本番の開催予定を取り消さない', async () => {
    mocks.storage.isScheduled = true;
    mocks.storage.confirmAnswered = true;
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO, 'test-channel-id');

    await handleConfirmMeetupButton(interaction);

    expect(mocks.storage.isScheduled).toBe(true);
    expect(mocks.storage.confirmAnswered).toBe(true);
  });

  it('YES を押しても本番の週を回答済みにしない', async () => {
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES, 'test-channel-id');

    await handleConfirmMeetupButton(interaction);

    expect(mocks.storage.isScheduled).toBe(false);
    expect(mocks.storage.confirmAnswered).toBe(false);
  });
});

describe('handleLatePreAnnounceButton', () => {
  it('事前告知を投稿し、結果をメッセージに反映する', async () => {
    mocks.storage.isScheduled = true;
    mocks.triggerPreAnnounce.mockImplementation(async () => {
      mocks.storage.preAnnouncePostUrl = 'https://x.com/foo/status/1';
    });
    const interaction = buttonInteraction('meetup:late-pre-announce:prod');

    await handleLatePreAnnounceButton(interaction, ['prod']);

    expect(mocks.triggerPreAnnounce).toHaveBeenCalledWith(interaction.client, true);
    expect((interaction.update.mock.calls[0]![0] as Payload).components).toEqual([]);
    expect((interaction.editReply.mock.calls[0]![0] as Payload).content)
      .toContain('https://x.com/foo/status/1');
  });

  it('test 引数ならテストモードで投稿する', async () => {
    mocks.storage.isScheduled = true;
    const interaction = buttonInteraction('meetup:late-pre-announce:test');

    await handleLatePreAnnounceButton(interaction, ['test']);

    expect(mocks.triggerPreAnnounce).toHaveBeenCalledWith(interaction.client, false);
  });

  it('投稿に失敗したら手動での再実行を案内する', async () => {
    mocks.storage.isScheduled = true;
    const interaction = buttonInteraction('meetup:late-pre-announce:prod');

    await handleLatePreAnnounceButton(interaction, ['prod']);

    expect((interaction.editReply.mock.calls[0]![0] as Payload).content).toContain('/pre-announce');
  });

  // ボタンを押すまでの間に状況が変わっていたら投稿しない
  it('開催予定が取り消されていれば投稿しない', async () => {
    const interaction = buttonInteraction('meetup:late-pre-announce:prod');

    await handleLatePreAnnounceButton(interaction, ['prod']);

    expect(mocks.triggerPreAnnounce).not.toHaveBeenCalled();
    expect((interaction.update.mock.calls[0]![0] as Payload).content).toContain('取り消されている');
  });

  it('既に投稿済みなら二重投稿しない', async () => {
    mocks.storage.isScheduled = true;
    mocks.storage.preAnnouncePostUrl = 'https://x.com/foo/status/1';
    const interaction = buttonInteraction('meetup:late-pre-announce:prod');

    await handleLatePreAnnounceButton(interaction, ['prod']);

    expect(mocks.triggerPreAnnounce).not.toHaveBeenCalled();
    expect((interaction.update.mock.calls[0]![0] as Payload).content).toContain('投稿済み');
  });
});

describe('VRChat イベントカレンダー', () => {
  it('YES で登録し、結果を同じチャンネルに流す', async () => {
    mocks.registerOnVrceve.mockResolvedValue({ content: '📅 VRChat イベントカレンダーに登録しました' });
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES);

    await handleConfirmMeetupButton(interaction);

    expect(mocks.registerOnVrceve).toHaveBeenCalledWith(true);
    expect(interaction.followUp).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('登録しました') }));
    expect(mocks.deleteFromVrceve).not.toHaveBeenCalled();
  });

  it('テストチャンネルの YES は、送らない登録（テスト）にする', async () => {
    await handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_YES, 'test-channel-id'));

    expect(mocks.registerOnVrceve).toHaveBeenCalledWith(false);
  });

  it('本番の NO では、登録済みのイベントを削除する', async () => {
    mocks.deleteFromVrceve.mockResolvedValue({ content: '🗑️ 削除しました' });
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO);

    await handleConfirmMeetupButton(interaction);

    expect(mocks.deleteFromVrceve).toHaveBeenCalled();
    expect(interaction.followUp).toHaveBeenCalledWith(expect.objectContaining({ content: '🗑️ 削除しました' }));
  });

  it('何もしなかったときは知らせない', async () => {
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO);

    await handleConfirmMeetupButton(interaction);

    expect(interaction.followUp).not.toHaveBeenCalled();
  });
});

describe('VRChat のグループのイベント', () => {
  it('YES で作り、結果を同じチャンネルに流す', async () => {
    mocks.registerVrcEvent.mockResolvedValue('🗓️ VRChat のグループのイベントに登録しました');
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES);

    await handleConfirmMeetupButton(interaction);

    expect(mocks.registerVrcEvent).toHaveBeenCalledWith(true);
    expect(interaction.followUp).toHaveBeenCalledWith({ content: '🗓️ VRChat のグループのイベントに登録しました' });
  });

  it('本番の NO では、作ったイベントを消す', async () => {
    mocks.deleteVrcEvent.mockResolvedValue('🗑️ 削除しました');
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO);

    await handleConfirmMeetupButton(interaction);

    expect(mocks.deleteVrcEvent).toHaveBeenCalled();
    expect(interaction.followUp).toHaveBeenCalledWith({ content: '🗑️ 削除しました' });
  });

  it('テストチャンネルの NO では消さない', async () => {
    await handleConfirmMeetupButton(buttonInteraction(CONFIRM_MEETUP_NO, 'test-channel-id'));

    expect(mocks.deleteVrcEvent).not.toHaveBeenCalled();
  });
});

describe('Discord のイベント', () => {
  it('YES でその週のイベントを作り、結果を同じチャンネルに流す', async () => {
    mocks.registerDiscordEvent.mockResolvedValue({ content: '📅 Discord のイベントを作りました' });
    const interaction = buttonInteraction(CONFIRM_MEETUP_YES);

    await handleConfirmMeetupButton(interaction);

    expect(mocks.registerDiscordEvent).toHaveBeenCalledWith(interaction.client, true);
    expect(interaction.followUp).toHaveBeenCalledWith({ content: '📅 Discord のイベントを作りました', files: [] });
  });

  it('本番の NO では、作ったイベントを消す', async () => {
    mocks.deleteDiscordEvent.mockResolvedValue('🗑️ 削除しました');
    const interaction = buttonInteraction(CONFIRM_MEETUP_NO);

    await handleConfirmMeetupButton(interaction);

    expect(mocks.deleteDiscordEvent).toHaveBeenCalledWith(interaction.client);
    expect(interaction.followUp).toHaveBeenCalledWith({ content: '🗑️ 削除しました', files: [] });
  });
});
