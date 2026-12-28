import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Client } from 'discord.js';
import type { Notice } from '../types';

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
    },
    postTweet: vi.fn(),
    postTweetWithImage: vi.fn(),
    postGroup: vi.fn(),
    postNotice: vi.fn(),
    config: {
      publicChannelId: 'ch-public',
      testChannelId: 'ch-test',
      operationsChannelId: 'ch-ops',
      announceRoleId: 'role-announce',
      vrcStateDir: '/state',
      xAccount: 'meetup',
      testXAccount: 'meetup_test',
      meetupWeekday: 5,
      ltDateCandidates: 8,
    },
  };
});

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../store', () => ({ noticeStore: mocks.store }));
vi.mock('../../../../x/xBot', () => ({ postTweet: mocks.postTweet, postTweetWithImage: mocks.postTweetWithImage }));
vi.mock('../../../../vrchat/postLtAnnouncement', () => ({ postLtGroupAnnouncement: mocks.postGroup }));
vi.mock('../../lt/index', () => ({ weightedLength: (text: string) => text.length * 2, X_MAX_WEIGHT: 280 }));

import { postNotice, postNoticeTest } from '../post';
import { GRACE_MS, recoverInterruptedNotices, runDueNotices } from '../runner';

function notice(patch: Partial<Notice> = {}): Notice {
  const base: Notice = {
    id: 'aaaaaa',
    isProd: true,
    at: new Date(2026, 11, 25, 20, 0).toISOString(),
    text: '年末のお知らせ\n12/25 が年内最後の集会です',
    xText: null,
    vrchatTitle: null,
    vrchatText: null,
    targets: ['x', 'discord', 'vrchat'],
    mention: true,
    vrchatNotify: true,
    imagePath: null,
    createdBy: 'operator',
    createdAt: 't',
    channelId: 'ch-registered',
    status: 'scheduled',
    results: {},
    ...patch,
  };
  mocks.notices.set(base.id, base);
  return base;
}

function client() {
  const send = vi.fn().mockResolvedValue({ url: 'https://discord.com/channels/1/2/3' });
  const fetch = vi.fn().mockResolvedValue({ send });
  return { client: { channels: { fetch } } as unknown as Client, send, fetch };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notices.clear();
  mocks.postTweet.mockResolvedValue('111');
  mocks.postTweetWithImage.mockResolvedValue('222');
  mocks.postGroup.mockResolvedValue('post_1');
});

describe('告知の投稿', () => {
  it('選んだ出し先すべてに出し、出し先ごとに控えを残して投稿済みにする', async () => {
    notice();
    const c = client();
    const result = await postNotice(c.client, 'aaaaaa');

    expect(mocks.postTweet).toHaveBeenCalledWith('年末のお知らせ\n12/25 が年内最後の集会です', true);
    expect(c.fetch).toHaveBeenCalledWith('ch-public');
    expect(c.send.mock.calls[0]![0]).toMatchObject({
      content: '<@&role-announce>\n年末のお知らせ\n12/25 が年内最後の集会です',
      allowedMentions: { roles: ['role-announce'] },
    });
    expect(mocks.postGroup).toHaveBeenCalledWith({
      isProd: true,
      title: '年末のお知らせ',
      body: '年末のお知らせ\n12/25 が年内最後の集会です',
      sendNotification: true,
    });
    expect(result?.notice.status).toBe('done');
    expect(result?.notice.results).toMatchObject({
      x: { ref: 'https://x.com/meetup/status/111' },
      discord: { ref: 'https://discord.com/channels/1/2/3' },
      vrchat: { ref: 'post_1' },
    });
    expect(result?.lines).toHaveLength(3);
  });

  it('X 用の本文・タイトル・メンションなし・通知なし・テストの出し先を使い分ける', async () => {
    notice({ isProd: false, xText: '短い本文', vrchatTitle: 'お知らせ', mention: false, vrchatNotify: false });
    const c = client();
    await postNotice(c.client, 'aaaaaa');

    expect(mocks.postTweet).toHaveBeenCalledWith('短い本文', false);
    expect(c.fetch).toHaveBeenCalledWith('ch-test');
    expect(c.send.mock.calls[0]![0]).toMatchObject({ content: '年末のお知らせ\n12/25 が年内最後の集会です', allowedMentions: { roles: [] } });
    expect(mocks.postGroup).toHaveBeenCalledWith(expect.objectContaining({ isProd: false, title: 'お知らせ', sendNotification: false }));
  });

  it('選んでいない出し先には出さない', async () => {
    notice({ targets: ['discord'] });
    const c = client();
    const result = await postNotice(c.client, 'aaaaaa');
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.postGroup).not.toHaveBeenCalled();
    expect(result?.notice.status).toBe('done');
  });

  it('画像があれば X と Discord に付ける', async () => {
    notice({ targets: ['x', 'discord'], imagePath: __filename });
    const c = client();
    await postNotice(c.client, 'aaaaaa');
    expect(mocks.postTweetWithImage).toHaveBeenCalledWith(expect.any(String), __filename, true);
    expect((c.send.mock.calls[0]![0] as { files: unknown[] }).files).toHaveLength(1);
  });

  it('1 つ失敗しても残りは出し、やり直すと失敗した出し先だけに出す', async () => {
    notice();
    mocks.postGroup.mockRejectedValueOnce(new Error('VRChat が混んでいます'));
    const c = client();

    const first = await postNotice(c.client, 'aaaaaa');
    expect(first?.notice.status).toBe('failed');
    expect(first?.notice.results.vrchat).toMatchObject({ ref: null, error: 'VRChat が混んでいます' });

    const second = await postNotice(c.client, 'aaaaaa');
    expect(second?.notice.status).toBe('done');
    expect(mocks.postTweet).toHaveBeenCalledTimes(1);
    expect(c.send).toHaveBeenCalledTimes(1);
    expect(mocks.postGroup).toHaveBeenCalledTimes(2);
  });

  it('取り消した告知・出し終わった告知には何もしない', async () => {
    notice({ status: 'cancelled' });
    const c = client();
    expect(await postNotice(c.client, 'aaaaaa')).toBeNull();
    notice({ status: 'done' });
    expect(await postNotice(c.client, 'aaaaaa')).toBeNull();
    expect(mocks.postTweet).not.toHaveBeenCalled();
  });

  it('同じ告知を同時に 2 回動かしても、出すのは 1 回だけ', async () => {
    notice({ targets: ['x'] });
    const c = client();
    const [a, b] = await Promise.all([postNotice(c.client, 'aaaaaa'), postNotice(c.client, 'aaaaaa')]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(mocks.postTweet).toHaveBeenCalledTimes(1);
  });
});

describe('時刻になった告知の見回り', () => {
  const AT = new Date(2026, 11, 25, 20, 0);

  it('時刻になった告知を出し、登録したチャンネルに結果を知らせる', async () => {
    notice({ targets: ['x'] });
    const c = client();
    expect(await runDueNotices(c.client, new Date(AT.getTime() + 5000))).toBe(1);
    expect(mocks.postTweet).toHaveBeenCalledTimes(1);
    expect(c.fetch).toHaveBeenCalledWith('ch-registered');
    expect((c.send.mock.calls[0]![0] as { content: string }).content).toContain('✅ 予約した告知を出しました。');
    expect(mocks.notices.get('aaaaaa')?.status).toBe('done');
  });

  it('時刻の前の告知と、予約中でない告知には触らない', async () => {
    notice({ targets: ['x'] });
    notice({ id: 'bbbbbb', targets: ['x'], status: 'cancelled', at: new Date(2026, 11, 20).toISOString() });
    const c = client();
    expect(await runDueNotices(c.client, new Date(AT.getTime() - 1000))).toBe(0);
    expect(mocks.postTweet).not.toHaveBeenCalled();
  });

  it('時刻を大きく過ぎていたら出さず、過ぎたと知らせて「今すぐ出す」ボタンを付ける', async () => {
    notice({ targets: ['x'] });
    const c = client();
    await runDueNotices(c.client, new Date(AT.getTime() + GRACE_MS + 1000));
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.notices.get('aaaaaa')?.status).toBe('missed');
    const message = c.send.mock.calls[0]![0] as { content: string; components: { toJSON(): { components: { custom_id: string }[] } }[] };
    expect(message.content).toContain('過ぎていたので、出していません');
    expect(message.components[0]!.toJSON().components.map(b => b.custom_id)).toEqual(['notice:run:aaaaaa', 'notice:cancel:aaaaaa']);
  });

  it('出せなかった出し先があれば、そう知らせる', async () => {
    notice({ targets: ['x'] });
    mocks.postTweet.mockRejectedValue(new Error('X が落ちています'));
    const c = client();
    await runDueNotices(c.client, AT);
    expect((c.send.mock.calls[0]![0] as { content: string }).content).toContain('出せなかった出し先があります');
    expect(mocks.notices.get('aaaaaa')?.status).toBe('failed');
  });

  it('投稿の途中で止まっていた告知は、出し直さずに知らせる', async () => {
    notice({ targets: ['x'], status: 'posting' });
    const c = client();
    expect(await recoverInterruptedNotices(c.client)).toBe(1);
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.notices.get('aaaaaa')?.status).toBe('failed');
    expect((c.send.mock.calls[0]![0] as { content: string }).content).toContain('投稿の途中で Bot が止まりました');
  });
});

describe('テストで今すぐ出す', () => {
  const content = {
    text: '年末のお知らせ',
    xText: null,
    vrchatTitle: null,
    vrchatText: null,
    mention: true,
    vrchatNotify: true,
    imagePath: null,
  };

  it('選んだ出し先の、テスト用のアカウント・チャンネル・グループに出す', async () => {
    const c = client();
    const lines = await postNoticeTest(c.client, content, ['x', 'discord', 'vrchat']);

    expect(mocks.postTweet).toHaveBeenCalledWith('年末のお知らせ', false);
    expect(c.fetch).toHaveBeenCalledWith('ch-test');
    expect(mocks.postGroup).toHaveBeenCalledWith(expect.objectContaining({ isProd: false, title: '年末のお知らせ' }));
    expect(lines).toEqual([
      '✅ X（テスト）: https://x.com/meetup_test/status/111',
      '✅ Discord のお知らせ（テスト）: https://discord.com/channels/1/2/3',
      '✅ VRChat グループ（テスト）: post_1',
    ]);
  });

  it('Discord のロールへのメンションは文面に出すだけで、通知は飛ばさない', async () => {
    const c = client();
    await postNoticeTest(c.client, content, ['discord']);
    expect(c.send.mock.calls[0]![0]).toMatchObject({
      content: '<@&role-announce>\n年末のお知らせ',
      allowedMentions: { roles: [] },
    });
  });

  it('予約の状態にも、出し先ごとの控えにも触らない', async () => {
    const before = notice({ targets: ['x'] });
    const c = client();
    await postNoticeTest(c.client, before, before.targets);
    expect(mocks.notices.get('aaaaaa')).toEqual(before);
  });

  it('1 つ失敗しても残りは出し、失敗を結果に出す', async () => {
    mocks.postTweet.mockRejectedValue(new Error('X が落ちています'));
    const c = client();
    const lines = await postNoticeTest(c.client, content, ['x', 'discord']);
    expect(lines[0]).toBe('❌ X（テスト）: 失敗 — X が落ちています');
    expect(lines[1]).toContain('✅ Discord のお知らせ（テスト）');
  });
});

describe('出し先ごとに文面を分ける', () => {
  it('X・Discord・VRChat グループに、それぞれの本文を出す', async () => {
    notice({ text: 'Discord の本文', xText: 'X の本文', vrchatText: 'VRChat の本文\n2 行目' });
    const c = client();
    await postNotice(c.client, 'aaaaaa');
    expect(mocks.postTweet).toHaveBeenCalledWith('X の本文', true);
    expect((c.send.mock.calls[0]![0] as { content: string }).content).toBe('<@&role-announce>\nDiscord の本文');
    expect(mocks.postGroup).toHaveBeenCalledWith(expect.objectContaining({ title: 'VRChat の本文', body: 'VRChat の本文\n2 行目' }));
  });
});

describe('下書き', () => {
  it('日時を過ぎていても、見回りは下書きを出さない', async () => {
    notice({ targets: ['x'], status: 'draft' });
    notice({ id: 'bbbbbb', targets: ['x'], status: 'draft', at: null });
    const c = client();
    expect(await runDueNotices(c.client, new Date(2027, 0, 1))).toBe(0);
    expect(await postNotice(c.client, 'aaaaaa')).toBeNull();
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.notices.get('aaaaaa')?.status).toBe('draft');
  });
});

describe('出し先ごとに日時を分けた告知', () => {
  const X_AT = new Date(2026, 11, 25, 19, 0);
  const VRCHAT_AT = new Date(2026, 11, 25, 21, 0);
  const staggered = (patch: Partial<Notice> = {}) => notice({
    targets: ['x', 'vrchat'], at: X_AT.toISOString(), atByTarget: { vrchat: VRCHAT_AT.toISOString() }, ...patch,
  });
  const reports = (c: ReturnType<typeof client>) => c.send.mock.calls.map(call => (call[0] as { content: string }).content);

  it('19 時に X だけ、21 時に VRChat グループだけに出し、最後に投稿済みにする', async () => {
    staggered();
    const c = client();
    expect(await runDueNotices(c.client, X_AT)).toBe(1);
    expect(mocks.postTweet).toHaveBeenCalledTimes(1);
    expect(mocks.postGroup).not.toHaveBeenCalled();
    expect(mocks.notices.get('aaaaaa')?.status).toBe('scheduled');
    expect(reports(c)[0]).toContain('🕒 残りは予定どおりに出します: 12月25日(金) 21:00（VRChat グループ）');

    // 間の見回りでは何もしない
    expect(await runDueNotices(c.client, new Date(X_AT.getTime() + 60 * 60 * 1000))).toBe(0);

    expect(await runDueNotices(c.client, VRCHAT_AT)).toBe(1);
    expect(mocks.postTweet).toHaveBeenCalledTimes(1);
    expect(mocks.postGroup).toHaveBeenCalledTimes(1);
    expect(mocks.notices.get('aaaaaa')?.status).toBe('done');
  });

  it('X に出せなくても、VRChat グループには予定どおりに出す。X は自動では出し直さない', async () => {
    staggered();
    mocks.postTweet.mockRejectedValue(new Error('X が落ちています'));
    const c = client();
    await runDueNotices(c.client, X_AT);
    expect(mocks.notices.get('aaaaaa')?.status).toBe('scheduled');
    expect(reports(c)[0]).toContain('⚠️ 予約した告知で、出せなかった出し先があります。');
    await runDueNotices(c.client, new Date(X_AT.getTime() + 20_000));
    expect(mocks.postTweet).toHaveBeenCalledTimes(1);
    await runDueNotices(c.client, VRCHAT_AT);
    expect(mocks.postGroup).toHaveBeenCalledTimes(1);
    expect(mocks.notices.get('aaaaaa')?.status).toBe('failed');
  });

  it('Bot が止まっていて X の時刻だけ大きく過ぎたら、X は出さずに知らせ、VRChat グループは予定どおりに出す', async () => {
    staggered();
    const c = client();
    await runDueNotices(c.client, new Date(X_AT.getTime() + GRACE_MS + 1000));
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.notices.get('aaaaaa')?.status).toBe('scheduled');
    expect(reports(c)[0]).toContain('12月25日(金) 19:00（X）');
    await runDueNotices(c.client, VRCHAT_AT);
    expect(mocks.postGroup).toHaveBeenCalledTimes(1);
    expect(mocks.postTweet).not.toHaveBeenCalled();
  });

  it('遅れた出し先と時刻ちょうどの出し先が重なったら、時刻ちょうどの方だけに出す', async () => {
    staggered();
    await runDueNotices(client().client, VRCHAT_AT);
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.postGroup).toHaveBeenCalledTimes(1);
    expect(mocks.notices.get('aaaaaa')?.status).toBe('failed');
  });

  it('X の投稿の途中で Bot が止まっても、X は出し直さず、VRChat グループは予定どおりに出す', async () => {
    staggered({ status: 'posting' });
    const c = client();
    await recoverInterruptedNotices(c.client, new Date(X_AT.getTime() + 60_000));
    expect(mocks.notices.get('aaaaaa')).toMatchObject({ status: 'scheduled', results: { x: { ref: null } } });
    await runDueNotices(c.client, VRCHAT_AT);
    expect(mocks.postTweet).not.toHaveBeenCalled();
    expect(mocks.postGroup).toHaveBeenCalledTimes(1);
  });
});
