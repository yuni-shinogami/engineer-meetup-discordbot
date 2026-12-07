import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// 開催日の算出はサーバーのローカルタイムゾーンに依存するため、
// 実行環境によらず結果が安定するよう明示的に JST に固定する。
process.env.TZ = 'Asia/Tokyo';

vi.mock('../../../../x/postAnnouncement', () => ({
  postAnnouncement: vi.fn().mockResolvedValue('tweet-id-123'),
}));

vi.mock('../../../config', () => ({
  config: {
    xAccount: 'MainAccount',
    testXAccount: 'TestAccount',
    meetupWeekday: 5,
  },
}));

vi.mock('../../../storage', () => ({
  storage: {
    lastTweetId: null as string | null,
    preAnnouncePostUrl: null as string | null,
    preAnnounceMissed: false,
    confirmMessageId: null as string | null,
    test: { lastTweetId: null as string | null, preAnnouncePostUrl: null as string | null, lastInviteUrl: null as string | null },
    announcement(isProd: boolean) {
      return isProd ? this : this.test;
    },
  },
}));

import { rememberConfirmMessage, sendConfirmMeetupToChannel, executePreAnnounce, buildLatePreAnnounceRow } from '../meetup';
import { postAnnouncement } from '../../../../x/postAnnouncement';
import { config } from '../../../config';
import { storage } from '../../../storage';
import type { Client } from 'discord.js';

const mockedPostAnnouncement = vi.mocked(postAnnouncement);

function makeClient(channel: unknown) {
  const fetch = vi.fn().mockResolvedValue(channel);
  return { client: { channels: { fetch } } as unknown as Client, fetch };
}

describe('sendConfirmMeetupToChannel', () => {
  it('YES/NOボタン付きメッセージをチャンネルに送信する', async () => {
    const send = vi.fn().mockResolvedValue({ id: 'msg-1' });
    const { client, fetch } = makeClient({ send });

    await expect(sendConfirmMeetupToChannel(client, 'channel-id')).resolves.toBe('msg-1');

    expect(fetch).toHaveBeenCalledWith('channel-id');
    expect(send).toHaveBeenCalledTimes(1);
    const [payload] = send.mock.calls[0]!;
    expect(payload.content).toContain('今週エンジニア集会やる？');
    expect(payload.components).toHaveLength(1);
  });

  it('チャンネルが見つからない場合はエラーを投げる', async () => {
    const { client } = makeClient(null);
    await expect(sendConfirmMeetupToChannel(client, 'channel-id')).rejects.toThrow('チャンネルが見つかりません');
  });
});

describe('executePreAnnounce', () => {
  beforeEach(() => {
    mockedPostAnnouncement.mockClear();
    storage.lastTweetId = null;
    storage.preAnnouncePostUrl = null;
    storage.announcement(false).lastTweetId = null;
    storage.announcement(false).preAnnouncePostUrl = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('直近の金曜日の日付を YYYY/MM/DD 形式で渡す', async () => {
    // 2026/07/13 は月曜日 -> 直近の金曜日は 2026/07/17
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-13T00:00:00+09:00'));

    await executePreAnnounce(true);

    expect(mockedPostAnnouncement).toHaveBeenCalledWith('2026/07/17', true);
  });

  it('当日が金曜日の場合はその日の日付を使う', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-17T00:00:00+09:00'));

    await executePreAnnounce(true);

    expect(mockedPostAnnouncement).toHaveBeenCalledWith('2026/07/17', true);
  });

  it('本番アカウントのツイートURLを組み立てて storage に保存する', async () => {
    const url = await executePreAnnounce(true);

    expect(mockedPostAnnouncement).toHaveBeenCalledWith(expect.any(String), true);
    expect(url).toBe('https://x.com/MainAccount/status/tweet-id-123');
    expect(storage.lastTweetId).toBe('tweet-id-123');
    expect(storage.preAnnouncePostUrl).toBe('https://x.com/MainAccount/status/tweet-id-123');
  });

  it('投稿できたら事前告知の見送りを解消する', async () => {
    storage.preAnnounceMissed = true;
    await executePreAnnounce(true);
    expect(storage.preAnnounceMissed).toBe(false);
  });

  it('テストアカウントのツイートURLを組み立てる', async () => {
    const url = await executePreAnnounce(false);

    expect(mockedPostAnnouncement).toHaveBeenCalledWith(expect.any(String), false);
    expect(url).toBe('https://x.com/TestAccount/status/tweet-id-123');
  });

  it('テストの事前告知はテスト用に控え、本番の引用元と見送りの記録には触れない', async () => {
    storage.lastTweetId = 'prod-tweet';
    storage.preAnnounceMissed = true;

    await executePreAnnounce(false);

    expect(storage.announcement(false).lastTweetId).toBe('tweet-id-123');
    expect(storage.announcement(false).preAnnouncePostUrl).toBe('https://x.com/TestAccount/status/tweet-id-123');
    expect(storage.lastTweetId).toBe('prod-tweet');
    expect(storage.preAnnounceMissed).toBe(true);
  });

  it('xAccount が未設定の場合は tweetId をそのまま URL 扱いにする', async () => {
    const original = config.xAccount;
    config.xAccount = '';
    try {
      const url = await executePreAnnounce(true);
      expect(url).toBe('tweet-id-123');
    } finally {
      config.xAccount = original;
    }
  });
});

describe('buildLatePreAnnounceRow', () => {
  it('本番／テストを customId に載せる', () => {
    const customId = (isProd: boolean) =>
      (buildLatePreAnnounceRow(isProd).components[0]!.toJSON() as { custom_id: string }).custom_id;
    expect(customId(true)).toBe('meetup:late-pre-announce:prod');
    expect(customId(false)).toBe('meetup:late-pre-announce:test');
  });
});


describe('rememberConfirmMessage', () => {
  function channelWith(old: { content: string; components: unknown[]; edit: ReturnType<typeof vi.fn> } | null) {
    const messages = { fetch: vi.fn(async () => { if (!old) throw new Error('Unknown Message'); return old; }) };
    return makeClient({ messages });
  }

  beforeEach(() => {
    storage.confirmMessageId = null;
  });

  it('新しい開催確認を最新として覚え、答えていない前の開催確認のボタンを消す', async () => {
    storage.confirmMessageId = 'old';
    const old = { content: '【運営確認】今週エンジニア集会やる？', components: [{}], edit: vi.fn(async () => undefined) };
    const { client } = channelWith(old);

    await rememberConfirmMessage(client, 'ch', 'new');

    expect(storage.confirmMessageId).toBe('new');
    expect(old.edit).toHaveBeenCalledWith({ content: expect.stringContaining('締め切りました'), components: [] });
  });

  it('前の開催確認がもう答えてあれば、そのままにする', async () => {
    storage.confirmMessageId = 'old';
    const old = { content: '【確認】…が選択されました', components: [], edit: vi.fn() };
    await rememberConfirmMessage(channelWith(old).client, 'ch', 'new');
    expect(old.edit).not.toHaveBeenCalled();
  });

  it('前の開催確認を直せなくても、新しい開催確認は覚える', async () => {
    storage.confirmMessageId = 'deleted';
    await rememberConfirmMessage(channelWith(null).client, 'ch', 'new');
    expect(storage.confirmMessageId).toBe('new');
  });
});
