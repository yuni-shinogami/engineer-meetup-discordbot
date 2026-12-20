import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../../config', () => ({
  config: { noticeStorePath: '/nonexistent/notices.json', noticeImagesDir: '/nonexistent/notice-images' },
}));

import { NoticeImageError, noticeImageExtension, NoticeStore } from '../store';
import type { NoticeInput } from '../types';

let dir: string;
let store: NoticeStore;

const input = (at: string): NoticeInput => ({
  isProd: false,
  at,
  text: '本文',
  xText: null,
  vrchatTitle: null,
  vrchatText: null,
  targets: ['discord'],
  mention: true,
  vrchatNotify: true,
  imagePath: null,
  createdBy: 'operator',
  channelId: 'ch-ops',
});

const open = () => new NoticeStore(path.join(dir, 'state', 'notices.json'), path.join(dir, 'state', 'notice-images'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-store-'));
  store = open();
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('NoticeStore', () => {
  it('予約すると予約中になり、読み直しても残っている', () => {
    const id = store.newId();
    expect(id).toMatch(/^[0-9a-f]{6}$/);
    store.add(id, input('2026-12-25T11:00:00.000Z'));
    expect(open().get(id)).toMatchObject({ id, status: 'scheduled', results: {}, text: '本文' });
  });

  it('一覧は出す日時の早い順', () => {
    store.add('bbbbbb', input('2026-12-26T11:00:00.000Z'));
    store.add('aaaaaa', input('2026-12-25T11:00:00.000Z'));
    expect(store.list().map(notice => notice.id)).toEqual(['aaaaaa', 'bbbbbb']);
  });

  it('書き換えると保存され、無い ID は例外にする', () => {
    store.add('aaaaaa', input('2026-12-25T11:00:00.000Z'));
    store.update('aaaaaa', { status: 'cancelled' });
    expect(open().get('aaaaaa')?.status).toBe('cancelled');
    expect(() => store.update('zzzzzz', { status: 'done' })).toThrow();
  });
});

describe('画像', () => {
  it('受け付ける形式だけ拡張子を返す', () => {
    expect(noticeImageExtension('image/png')).toBe('png');
    expect(noticeImageExtension('image/jpeg; charset=binary')).toBe('jpg');
    expect(noticeImageExtension('application/pdf')).toBeNull();
    expect(noticeImageExtension(null)).toBeNull();
  });

  const respond = (body: Uint8Array, contentType: string, ok = true) =>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok,
      status: ok ? 200 : 404,
      headers: { get: () => contentType },
      arrayBuffer: async () => body.buffer,
    }));

  it('添付を取ってきて、告知の ID の名前で保存する', async () => {
    respond(new Uint8Array([1, 2, 3]), 'image/png');
    const saved = await store.saveImage('aaaaaa', 'https://cdn.example/a.png');
    expect(path.basename(saved)).toBe('aaaaaa.png');
    expect([...fs.readFileSync(saved)]).toEqual([1, 2, 3]);
  });

  it('画像でないもの・5MB を超えるもの・取れなかったものは断る', async () => {
    respond(new Uint8Array([1]), 'text/html');
    await expect(store.saveImage('aaaaaa', 'https://cdn.example/a')).rejects.toBeInstanceOf(NoticeImageError);
    respond(new Uint8Array(5 * 1024 * 1024 + 1), 'image/png');
    await expect(store.saveImage('aaaaaa', 'https://cdn.example/a')).rejects.toBeInstanceOf(NoticeImageError);
    respond(new Uint8Array([1]), 'image/png', false);
    await expect(store.saveImage('aaaaaa', 'https://cdn.example/a')).rejects.toBeInstanceOf(NoticeImageError);
  });
});

describe('前に予約したレコード', () => {
  it('VRChat グループ用の本文が無いレコードは、無いものとして読む', () => {
    const file = path.join(dir, 'state', 'notices.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const { vrchatText: _omitted, ...old } = { ...input('2026-12-25T11:00:00.000Z'), id: 'aaaaaa', createdAt: 't', status: 'scheduled', results: {} };
    fs.writeFileSync(file, JSON.stringify({ notices: [old] }));
    expect(open().get('aaaaaa')?.vrchatText).toBeNull();
  });
});

describe('下書き', () => {
  it('下書きとして残すと、予約中にはならない。日時が未定の下書きは一覧の先頭に並ぶ', () => {
    store.add('bbbbbb', input('2026-12-25T11:00:00.000Z'));
    store.add('aaaaaa', { ...input(''), at: null }, 'draft');
    expect(open().get('aaaaaa')).toMatchObject({ status: 'draft', at: null });
    expect(store.list().map(notice => notice.id)).toEqual(['aaaaaa', 'bbbbbb']);
  });
});
