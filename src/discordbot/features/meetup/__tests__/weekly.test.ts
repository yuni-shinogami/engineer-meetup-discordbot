import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../meetup', () => ({
  sendConfirmMeetupToChannel: vi.fn().mockResolvedValue('msg-1'),
  rememberConfirmMessage: vi.fn().mockResolvedValue(undefined),
  executePreAnnounce: vi.fn(),
}));

vi.mock('../../../config', () => ({
  config: {
    operationsChannelId: 'ops-channel-id',
    testChannelId: 'test-channel-id',
    operatorRoleId: 'operator-role-id',
  },
}));

vi.mock('../../../storage', () => ({
  storage: {
    isScheduled: true,
    confirmAnswered: false,
    preAnnounceMissed: false,
    confirmSentOn: null as string | null,
  },
}));

vi.mock('../../lt/weekly-announce', () => ({
  runWeeklyLtAnnounce: vi.fn().mockResolvedValue(null),
}));

import { triggerConfirmMeetup, triggerPreAnnounce } from '../weekly';
import { runWeeklyLtAnnounce } from '../../lt/weekly-announce';
import { PRE_ANNOUNCE_TARGETS } from '../../lt/announce';
import { sendConfirmMeetupToChannel, executePreAnnounce, rememberConfirmMessage } from '../meetup';
import { storage } from '../../../storage';
import type { Client } from 'discord.js';

const mockedSendConfirm = vi.mocked(sendConfirmMeetupToChannel);
const mockedExecutePreAnnounce = vi.mocked(executePreAnnounce);

function makeClient(send = vi.fn().mockResolvedValue(undefined)) {
  const channel = { send };
  const fetch = vi.fn().mockResolvedValue(channel);
  return { client: { channels: { fetch } } as unknown as Client, fetch, send };
}

describe('triggerConfirmMeetup', () => {
  beforeEach(() => {
    mockedSendConfirm.mockClear();
    vi.mocked(rememberConfirmMessage).mockClear();
    storage.confirmSentOn = null;
  });

  it('同じ日に 2 回呼ばれても、本番には 1 回しか送らない', async () => {
    const { client } = makeClient();
    const monday = new Date(2026, 11, 7, 12, 0);
    await triggerConfirmMeetup(client, true, monday);
    await triggerConfirmMeetup(client, true, new Date(2026, 11, 7, 12, 0, 1));
    expect(mockedSendConfirm).toHaveBeenCalledTimes(1);
    expect(storage.confirmSentOn).toBe('2026-12-07');
    // 次の週はまた送る
    await triggerConfirmMeetup(client, true, new Date(2026, 11, 14, 12, 0));
    expect(mockedSendConfirm).toHaveBeenCalledTimes(2);
  });

  it('本番に送った開催確認を最新として覚える', async () => {
    const { client } = makeClient();
    await triggerConfirmMeetup(client, true);
    expect(rememberConfirmMessage).toHaveBeenCalledWith(client, 'ops-channel-id', 'msg-1');
  });

  it('テストチャンネルへは同じ日でも送り、最新の開催確認も変えない', async () => {
    const { client } = makeClient();
    storage.confirmSentOn = '2026-12-07';
    await triggerConfirmMeetup(client, false, new Date(2026, 11, 7, 12, 0));
    expect(mockedSendConfirm).toHaveBeenCalledWith(client, 'test-channel-id');
    expect(rememberConfirmMessage).not.toHaveBeenCalled();
  });

  it('isProd: true の場合は運営チャンネルへ送る', async () => {
    const { client } = makeClient();
    await triggerConfirmMeetup(client, true);
    expect(mockedSendConfirm).toHaveBeenCalledWith(client, 'ops-channel-id');
  });

  it('isProd: false の場合はテストチャンネルへ送る', async () => {
    const { client } = makeClient();
    await triggerConfirmMeetup(client, false);
    expect(mockedSendConfirm).toHaveBeenCalledWith(client, 'test-channel-id');
  });

  it('定期の開催確認で前の週の回答と見送りをリセットする', async () => {
    storage.confirmAnswered = true;
    storage.preAnnounceMissed = true;
    const { client } = makeClient();

    await triggerConfirmMeetup(client, true);

    expect(storage.confirmAnswered).toBe(false);
    expect(storage.preAnnounceMissed).toBe(false);
  });

  it('テストチャンネルへの送信では本番の週次状態に触れない', async () => {
    storage.confirmAnswered = true;
    storage.preAnnounceMissed = true;
    const { client } = makeClient();

    await triggerConfirmMeetup(client, false);

    expect(storage.confirmAnswered).toBe(true);
    expect(storage.preAnnounceMissed).toBe(true);
  });
});

describe('triggerPreAnnounce', () => {
  const mockedRunWeeklyLt = vi.mocked(runWeeklyLtAnnounce);

  beforeEach(() => {
    mockedExecutePreAnnounce.mockReset();
    mockedRunWeeklyLt.mockReset();
    mockedRunWeeklyLt.mockResolvedValue(null);
    storage.isScheduled = true;
    storage.confirmAnswered = false;
    storage.preAnnounceMissed = false;
  });

  it('NO が回答済みの場合は何も投稿せず、見送ったことだけ記録する', async () => {
    storage.isScheduled = false;
    storage.confirmAnswered = true;
    const { client, fetch } = makeClient();

    await triggerPreAnnounce(client, true);

    expect(mockedExecutePreAnnounce).not.toHaveBeenCalled();
    expect(mockedRunWeeklyLt).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.preAnnounceMissed).toBe(true);
  });

  // 開催決定が遅れると X の告知を忘れるので、時刻になったら運営に知らせる
  it('開催確認が未回答の場合は運営ロールにメンションしてリマインドする', async () => {
    storage.isScheduled = false;
    const { client, fetch, send } = makeClient();

    await triggerPreAnnounce(client, true);

    expect(mockedExecutePreAnnounce).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith('ops-channel-id');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.stringContaining('<@&operator-role-id>'));
    expect(send).toHaveBeenCalledWith(expect.stringContaining('開催確認がまだ回答されていない'));
    expect(storage.preAnnounceMissed).toBe(true);
  });

  // 普段の運用どおり、前日告知と同じタイミングで LT のお知らせも出す
  it('事前告知に続けて翌日の LT 告知も投稿し、結果を運営チャンネルに流す', async () => {
    mockedExecutePreAnnounce.mockResolvedValue('https://x.com/foo/status/1');
    mockedRunWeeklyLt.mockResolvedValue('📣 9月4日(金) の LT 告知\n✅ X: tweet-1');
    const { client, send } = makeClient();

    await triggerPreAnnounce(client, true);

    expect(mockedRunWeeklyLt).toHaveBeenCalledWith(client, true, { targets: PRE_ANNOUNCE_TARGETS });
    expect(send).toHaveBeenLastCalledWith(expect.stringContaining('✅ X: tweet-1'));
  });

  it('LT の予定が無ければ運営チャンネルに余計な通知を出さない', async () => {
    mockedExecutePreAnnounce.mockResolvedValue('https://x.com/foo/status/1');
    const { client, send } = makeClient();

    await triggerPreAnnounce(client, true);

    expect(send).toHaveBeenCalledTimes(1);
  });

  // LT 告知は事前告知とは独立した投稿なので、片方の失敗で巻き添えにしない
  it('事前告知が失敗しても LT 告知は実行する', async () => {
    mockedExecutePreAnnounce.mockRejectedValue(new Error('X API error'));
    const { client } = makeClient();

    await triggerPreAnnounce(client, true);

    expect(mockedRunWeeklyLt).toHaveBeenCalled();
  });

  it('成功時は事前告知URLを添えて運営チャンネルに通知する', async () => {
    mockedExecutePreAnnounce.mockResolvedValue('https://x.com/foo/status/1');
    const { client, fetch, send } = makeClient();

    await triggerPreAnnounce(client, true);

    expect(mockedExecutePreAnnounce).toHaveBeenCalledWith(true);
    expect(fetch).toHaveBeenCalledWith('ops-channel-id');
    expect(send).toHaveBeenCalledWith('事前告知ツイートを投稿しました。\nhttps://x.com/foo/status/1');
  });

  it('isProd: false の場合はテストチャンネルに通知する', async () => {
    mockedExecutePreAnnounce.mockResolvedValue('https://x.com/foo/status/1');
    const { client, fetch } = makeClient();

    await triggerPreAnnounce(client, false);

    expect(fetch).toHaveBeenCalledWith('test-channel-id');
  });

  it('事前告知の投稿に失敗した場合はエラーメッセージを通知し、例外は投げない', async () => {
    mockedExecutePreAnnounce.mockRejectedValue(new Error('X API error'));
    const { client, send } = makeClient();

    await expect(triggerPreAnnounce(client, true)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledWith('【エラー】事前告知ツイートの投稿に失敗しました。');
  });
});
