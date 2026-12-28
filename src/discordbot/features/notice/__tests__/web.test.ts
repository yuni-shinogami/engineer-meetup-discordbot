import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { Client } from 'discord.js';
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
      add: (id: string, input: NoticeInput, status: 'scheduled' | 'draft' = 'scheduled') => {
        const notice: Notice = { ...input, id, createdAt: 't', status, results: {} };
        notices.set(id, notice);
        return notice;
      },
      newId: () => 'abc123',
      saveImageData: vi.fn(),
      removeImage: vi.fn(),
    },
    postNotice: vi.fn(),
    postNoticeTest: vi.fn(),
    config: { adminWebPort: 0, adminWebAllowedLogins: 'Owner@Example.com, second@example.com', meetupWeekday: 5, ltDateCandidates: 8 },
  };
});

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../post', () => ({ postNotice: mocks.postNotice, postNoticeTest: mocks.postNoticeTest }));
vi.mock('../store', () => ({
  noticeStore: mocks.store,
  NOTICE_IMAGE_MAX_BYTES: 5 * 1024 * 1024,
  NoticeImageError: class NoticeImageError extends Error {},
}));
vi.mock('../../lt/index', () => ({ weightedLength: (text: string) => text.length * 2, X_MAX_WEIGHT: 280 }));

import { createNoticeWebServer } from '../web';

let server: Server;
let base: string;
const client = {} as Client;

const OWNER = { 'Tailscale-User-Login': 'owner@example.com' };
const WRITE = { ...OWNER, 'X-Notice-Web': '1', 'Content-Type': 'application/json' };

const request = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, init);
const post = (path: string, body: unknown, headers: Record<string, string> = WRITE, method = 'POST') =>
  request(path, { method, headers, body: JSON.stringify(body) });

const valid = (patch: Record<string, unknown> = {}) => ({
  at: '2099-12-25T20:00',
  targets: ['x', 'discord'],
  isProd: true,
  text: '年末のお知らせ',
  xText: '',
  vrchatTitle: '',
  mention: true,
  vrchatNotify: false,
  ...patch,
});

function stored(patch: Partial<Notice> = {}): Notice {
  mocks.store.add('abc123', {
    isProd: true,
    at: new Date(2099, 11, 25, 20, 0).toISOString(),
    text: '本文',
    xText: null,
    vrchatTitle: null,
    vrchatText: null,
    targets: ['x'],
    mention: true,
    vrchatNotify: true,
    imagePath: null,
    createdBy: 'owner@example.com',
    channelId: '',
  });
  return mocks.store.update('abc123', patch);
}

beforeAll(async () => {
  server = createNoticeWebServer(client);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notices.clear();
});

describe('誰が使えるか', () => {
  it('tailnet のログイン名が無い・許可していない人は、画面も API も使えない', async () => {
    expect((await request('')).status).toBe(403);
    expect((await request('api/notices', { headers: { 'Tailscale-User-Login': 'stranger@example.com' } })).status).toBe(403);
  });

  it('許可した人は使える（大文字と小文字は区別しない）', async () => {
    const page = await request('', { headers: OWNER });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>告知の予約</title>');
    const list = await request('api/notices', { headers: { 'Tailscale-User-Login': 'OWNER@example.com' } });
    expect(await list.json()).toMatchObject({ me: 'owner@example.com', notices: [] });
  });

  it('書き換えは、画面の JavaScript が付けるヘッダーが無ければ断る（ほかのサイトから送らせない）', async () => {
    const res = await post('api/notices', valid(), { ...OWNER, 'Content-Type': 'application/json' });
    expect(res.status).toBe(403);
    expect(mocks.notices.size).toBe(0);
  });
});

describe('予約する', () => {
  it('日時・出し先・文面を送ると予約し、結果は運営チャンネルに知らせる設定にする', async () => {
    const res = await post('api/notices', valid());
    expect(res.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({
      at: new Date(2099, 11, 25, 20, 0).toISOString(),
      targets: ['x', 'discord'],
      isProd: true,
      text: '年末のお知らせ',
      xText: null,
      vrchatTitle: null,
      vrchatText: null,
      mention: true,
      vrchatNotify: false,
      imagePath: null,
      createdBy: 'owner@example.com',
      channelId: '',
      status: 'scheduled',
    });
    const { notice } = await res.json() as { notice: Record<string, unknown> };
    expect(notice).toMatchObject({ id: 'abc123', atLocal: '2099-12-25T20:00', atLabel: '12月25日(金) 20:00', hasImage: false });
    // サーバーのファイルのパスは画面に渡さない
    expect(notice).not.toHaveProperty('imagePath');
  });

  it('画像を付けたら保存する', async () => {
    mocks.store.saveImageData.mockReturnValue('/state/notice-images/abc123.png');
    await post('api/notices', valid({ image: `data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}` }));
    expect(mocks.store.saveImageData).toHaveBeenCalledWith('abc123', Buffer.from([1, 2, 3]), 'image/png');
    expect(mocks.notices.get('abc123')?.imagePath).toBe('/state/notice-images/abc123.png');
  });

  it('過ぎた日時・読めない日時・出し先なし・X に長すぎる文面は、理由を返して予約しない', async () => {
    for (const patch of [{ at: '2020-01-01T10:00' }, { at: 'あした' }, { targets: [] }, { text: 'あ'.repeat(141) }]) {
      const res = await post('api/notices', valid(patch));
      expect(res.status, JSON.stringify(patch)).toBe(400);
      expect((await res.json() as { error: string }).error).not.toBe('');
    }
    expect(mocks.notices.size).toBe(0);
  });
});

describe('直す・取り消す・出し直す', () => {
  it('予約中の告知は、文面・日時・出し先を変えられる', async () => {
    stored();
    const res = await post('api/notices/abc123', valid({ at: '2099-12-26T21:30', text: '直した本文', targets: ['discord'] }), WRITE, 'PUT');
    expect(res.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({
      at: new Date(2099, 11, 26, 21, 30).toISOString(),
      text: '直した本文',
      targets: ['discord'],
    });
  });

  it('画像は、送らなければそのまま、null なら外す', async () => {
    stored({ imagePath: '/state/notice-images/abc123.png' });
    await post('api/notices/abc123', valid(), WRITE, 'PUT');
    expect(mocks.notices.get('abc123')?.imagePath).toBe('/state/notice-images/abc123.png');
    await post('api/notices/abc123', valid({ image: null }), WRITE, 'PUT');
    expect(mocks.notices.get('abc123')?.imagePath).toBeNull();
  });

  it('出し終わった告知は変えられない', async () => {
    stored({ status: 'done' });
    const res = await post('api/notices/abc123', valid({ text: '直した本文' }), WRITE, 'PUT');
    expect(res.status).toBe(400);
    expect(mocks.notices.get('abc123')?.text).toBe('本文');
  });

  it('予約中の告知は取り消せる。出し終わった告知は取り消せない', async () => {
    stored();
    expect((await post('api/notices/abc123/cancel', {})).status).toBe(200);
    expect(mocks.notices.get('abc123')?.status).toBe('cancelled');
    stored({ status: 'done' });
    expect((await post('api/notices/abc123/cancel', {})).status).toBe(400);
  });

  it('「残りを今すぐ出す」は、出せなかった告知・時刻を過ぎた告知だけで動く', async () => {
    stored({ status: 'failed' });
    mocks.postNotice.mockResolvedValue({ notice: { ...mocks.notices.get('abc123')!, status: 'done' }, lines: ['✅ X: url'] });
    const res = await post('api/notices/abc123/run', {});
    expect(await res.json()).toMatchObject({ notice: { status: 'done' }, lines: ['✅ X: url'] });
    expect(mocks.postNotice).toHaveBeenCalledWith(client, 'abc123', ['x']);

    stored({ status: 'scheduled' });
    expect((await post('api/notices/abc123/run', {})).status).toBe(400);
    expect(mocks.postNotice).toHaveBeenCalledTimes(1);
  });
});

describe('テストで今すぐ出す', () => {
  it('入力中の内容を、予約せずにテスト用の出し先へ出す（日時は見ない）', async () => {
    mocks.postNoticeTest.mockResolvedValue(['✅ X（テスト）: url']);
    const res = await post('api/notices/test', valid({ at: '', targets: ['x'], xText: '短い本文' }));
    expect(await res.json()).toEqual({ lines: ['✅ X（テスト）: url'] });
    expect(mocks.postNoticeTest).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ text: '年末のお知らせ', xText: '短い本文', imagePath: null }),
      ['x'],
    );
    expect(mocks.notices.size).toBe(0);
  });

  it('予約した告知の画像は、そのまま使う', async () => {
    stored({ imagePath: '/state/notice-images/abc123.png' });
    mocks.postNoticeTest.mockResolvedValue([]);
    await post('api/notices/test', valid({ imageFrom: 'abc123' }));
    expect(mocks.postNoticeTest.mock.calls[0]![1]).toMatchObject({ imagePath: '/state/notice-images/abc123.png' });
    expect(mocks.store.removeImage).not.toHaveBeenCalled();
  });

  it('選び直した画像は一時的に置いて使い、出し終わったら消す（失敗しても消す）', async () => {
    mocks.store.saveImageData.mockReturnValue('/state/notice-images/test-abc123.png');
    mocks.postNoticeTest.mockRejectedValue(new Error('落ちた'));
    const res = await post('api/notices/test', valid({ image: `data:image/png;base64,${Buffer.from([1]).toString('base64')}` }));
    expect(res.status).toBe(500);
    expect(mocks.postNoticeTest.mock.calls[0]![1]).toMatchObject({ imagePath: '/state/notice-images/test-abc123.png' });
    expect(mocks.store.removeImage).toHaveBeenCalledWith('/state/notice-images/test-abc123.png');
  });

  it('文面に問題があれば出さない', async () => {
    const res = await post('api/notices/test', valid({ targets: ['x'], text: 'あ'.repeat(141) }));
    expect(res.status).toBe(400);
    expect(mocks.postNoticeTest).not.toHaveBeenCalled();
  });
});

describe('VRChat グループ用の本文', () => {
  it('画面から送ると予約に入り、空なら入れない', async () => {
    await post('api/notices', valid({ targets: ['vrchat'], vrchatText: 'VRChat の本文' }));
    expect(mocks.notices.get('abc123')?.vrchatText).toBe('VRChat の本文');
    await post('api/notices/abc123', valid({ targets: ['vrchat'], vrchatText: '  ' }), WRITE, 'PUT');
    expect(mocks.notices.get('abc123')?.vrchatText).toBeNull();
  });
});

describe('下書き', () => {
  it('日時も出し先も決めずに、書きかけのまま残せる（X の上限を超えていてもよい）', async () => {
    const res = await post('api/notices', valid({ draft: true, at: '', targets: [], text: 'あ'.repeat(200) }));
    expect(res.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({ status: 'draft', at: null, targets: [] });
    expect((await res.json() as { notice: Record<string, unknown> }).notice).toMatchObject({ atLocal: '', atLabel: '日時未定' });
  });

  it('文面が何もない下書きは残さない', async () => {
    const res = await post('api/notices', valid({ draft: true, text: '', xText: '', vrchatText: '' }));
    expect(res.status).toBe(400);
    expect(mocks.notices.size).toBe(0);
  });

  it('下書きを予約するときは、予約と同じ確かめをする', async () => {
    stored({ status: 'draft', at: null });
    const bad = await post('api/notices/abc123', valid({ at: '' }), WRITE, 'PUT');
    expect(bad.status).toBe(400);
    expect(mocks.notices.get('abc123')?.status).toBe('draft');

    const ok = await post('api/notices/abc123', valid(), WRITE, 'PUT');
    expect(ok.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({ status: 'scheduled', at: new Date(2099, 11, 25, 20, 0).toISOString() });
  });

  it('予約中の告知を下書きに戻すと、予約から外れる', async () => {
    stored();
    await post('api/notices/abc123', valid({ draft: true }), WRITE, 'PUT');
    expect(mocks.notices.get('abc123')?.status).toBe('draft');
  });

  it('下書きは捨てられる', async () => {
    stored({ status: 'draft' });
    expect((await post('api/notices/abc123/cancel', {})).status).toBe(200);
    expect(mocks.notices.get('abc123')?.status).toBe('cancelled');
  });
});

describe('予約せずに今すぐ出す', () => {
  const posted = () => mocks.postNotice.mockImplementation(async (_client: unknown, id: string) => ({
    notice: mocks.store.update(id, { status: 'done' }),
    lines: ['✅ X: url'],
  }));

  it('新しい告知を、日時を決めずにその場で出す。出した告知は記録に残る', async () => {
    posted();
    const res = await post('api/notices/publish', valid({ at: '', targets: ['x'] }));
    expect(await res.json()).toMatchObject({ notice: { id: 'abc123', status: 'done' }, lines: ['✅ X: url'] });
    expect(mocks.postNotice).toHaveBeenCalledWith(client, 'abc123');
    const saved = mocks.notices.get('abc123')!;
    expect(saved).toMatchObject({ text: '年末のお知らせ', targets: ['x'], isProd: true, createdBy: 'owner@example.com' });
    // 出した日時が入る
    expect(Math.abs(new Date(saved.at!).getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('下書きや予約中の告知を、入力中の内容に直してから出す', async () => {
    posted();
    stored({ status: 'draft', at: null });
    const res = await post('api/notices/abc123/publish', valid({ text: '直した本文', targets: ['discord'] }));
    expect(res.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({ text: '直した本文', targets: ['discord'], status: 'done' });
    expect(mocks.postNotice).toHaveBeenCalledTimes(1);
  });

  it('文面に問題があれば、保存も投稿もしない', async () => {
    const res = await post('api/notices/publish', valid({ targets: ['x'], text: 'あ'.repeat(141) }));
    expect(res.status).toBe(400);
    expect(mocks.notices.size).toBe(0);
    expect(mocks.postNotice).not.toHaveBeenCalled();
  });

  it('出し終わった告知・取り消した告知は、もう一度は出さない', async () => {
    for (const status of ['done', 'cancelled'] as const) {
      stored({ status });
      expect((await post('api/notices/abc123/publish', valid())).status).toBe(400);
    }
    expect(mocks.postNotice).not.toHaveBeenCalled();
  });
});

describe('出し先ごとに日時を分ける', () => {
  const X_AT = new Date(2099, 11, 25, 19, 0).toISOString();
  const VRCHAT_AT = new Date(2099, 11, 25, 21, 0).toISOString();
  const staggered = (patch: Record<string, unknown> = {}) => valid({
    targets: ['x', 'discord', 'vrchat'],
    atByTarget: { x: '2099-12-25T19:00', discord: '2099-12-25T19:00', vrchat: '2099-12-25T21:00' },
    ...patch,
  });
  const postedX = { x: { ref: 'https://x.com/1', postedAt: 't', error: null } };

  it('いちばん早い日時を告知の日時にし、違う出し先の日時だけを別に持つ', async () => {
    const res = await post('api/notices', staggered());
    expect(res.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({ at: X_AT, atByTarget: { vrchat: VRCHAT_AT } });
    expect((await res.json() as { notice: Record<string, unknown> }).notice).toMatchObject({
      staggered: true,
      atLocalByTarget: { x: '2099-12-25T19:00', discord: '2099-12-25T19:00', vrchat: '2099-12-25T21:00' },
      atLabel: '12月25日(金) 19:00（X・Discord のお知らせ）／12月25日(金) 21:00（VRChat グループ）',
    });
  });

  it('分けるのをやめると、全部の出し先が同じ日時に戻る', async () => {
    await post('api/notices', staggered());
    await post('api/notices/abc123', valid({ targets: ['x', 'vrchat'] }), WRITE, 'PUT');
    expect(mocks.notices.get('abc123')).toMatchObject({ at: new Date(2099, 11, 25, 20, 0).toISOString(), atByTarget: {} });
  });

  it('過ぎた日時・空の日時があれば、どの出し先かを返して予約しない。選んでいない出し先の日時は見ない', async () => {
    for (const vrchat of ['2020-01-01T21:00', '']) {
      const res = await post('api/notices', staggered({ atByTarget: { x: '2099-12-25T19:00', discord: '2099-12-25T19:00', vrchat } }));
      expect(res.status).toBe(400);
      expect((await res.json() as { error: string }).error).toContain('VRChat グループ');
    }
    expect((await post('api/notices', staggered({ targets: ['x'], atByTarget: { x: '2099-12-25T19:00', vrchat: '' } }))).status).toBe(200);
  });

  it('下書きでも分けた日時を残す', async () => {
    await post('api/notices', staggered({ draft: true }));
    expect(mocks.notices.get('abc123')).toMatchObject({ status: 'draft', at: X_AT, atByTarget: { vrchat: VRCHAT_AT } });
  });

  it('一部を出した後に直しても、出したものは変えず、残りの日時と文面だけを変える', async () => {
    const past = new Date(2020, 0, 1, 19, 0).toISOString();
    stored({ targets: ['x', 'vrchat'], at: past, atByTarget: { vrchat: VRCHAT_AT }, results: postedX });
    const res = await post('api/notices/abc123', staggered({
      targets: ['vrchat'], isProd: false, vrchatText: '直した本文', atByTarget: { vrchat: '2099-12-25T22:00' },
    }), WRITE, 'PUT');
    expect(res.status).toBe(200);
    expect(mocks.notices.get('abc123')).toMatchObject({
      targets: ['x', 'vrchat'],
      isProd: true,
      at: past,
      atByTarget: { vrchat: new Date(2099, 11, 25, 22, 0).toISOString() },
      vrchatText: '直した本文',
      results: postedX,
    });
  });

  it('一部を出した告知は下書きに戻せない', async () => {
    stored({ targets: ['x', 'vrchat'], atByTarget: { vrchat: VRCHAT_AT }, results: postedX });
    expect((await post('api/notices/abc123', staggered({ draft: true }), WRITE, 'PUT')).status).toBe(400);
    expect(mocks.notices.get('abc123')?.status).toBe('scheduled');
  });

  it('出せなかった出し先は、日時を変えなければ控えを残し、先の日時に変えればもう一度予約する', async () => {
    const past = new Date(2020, 0, 1, 19, 0).toISOString();
    const failedX = { x: { ref: null, postedAt: null, error: 'X が落ちています' } };
    stored({ targets: ['x', 'vrchat'], at: past, atByTarget: { vrchat: VRCHAT_AT }, results: failedX });
    const body = (x: string) => staggered({ targets: ['x', 'vrchat'], atByTarget: { x, vrchat: '2099-12-25T21:00' } });
    expect((await post('api/notices/abc123', body('2020-01-01T19:00'), WRITE, 'PUT')).status).toBe(200);
    expect(mocks.notices.get('abc123')?.results).toEqual(failedX);
    expect((await post('api/notices/abc123', body('2099-12-25T20:30'), WRITE, 'PUT')).status).toBe(200);
    expect(mocks.notices.get('abc123')?.results).toEqual({});
  });

  it('残りを待っている間に「今すぐ出す」と、出せなかった出し先だけに出す', async () => {
    const failedX = { x: { ref: null, postedAt: null, error: 'X が落ちています' } };
    stored({ targets: ['x', 'vrchat'], atByTarget: { vrchat: VRCHAT_AT }, results: failedX });
    mocks.postNotice.mockResolvedValue({ notice: mocks.notices.get('abc123')!, lines: ['✅ X: url'] });
    expect((await post('api/notices/abc123/run', {})).status).toBe(200);
    expect(mocks.postNotice).toHaveBeenCalledWith(client, 'abc123', ['x']);
  });

  it('予約せずに今すぐ出すと、分けた日時は使わない。もう出した出し先の控えは残す', async () => {
    mocks.postNotice.mockImplementation(async (_client: unknown, id: string) => ({ notice: mocks.store.get(id)!, lines: [] }));
    stored({ targets: ['x', 'vrchat'], at: X_AT, atByTarget: { vrchat: VRCHAT_AT }, results: postedX });
    expect((await post('api/notices/abc123/publish', staggered({ targets: ['x', 'vrchat'] }))).status).toBe(200);
    const saved = mocks.notices.get('abc123')!;
    expect(saved.results).toEqual(postedX);
    expect(Math.abs(new Date(saved.at!).getTime() - Date.now())).toBeLessThan(60_000);
    expect(saved.atByTarget).toEqual({ x: X_AT });
  });
});
