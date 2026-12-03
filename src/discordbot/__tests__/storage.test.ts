import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { config } from '../config';
import { Storage } from '../storage';

describe('Storage', () => {
  let dir: string;
  let storagePath: string;
  let originalStoragePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'storage-test-'));
    storagePath = join(dir, 'storage.json');
    originalStoragePath = config.storagePath;
    config.storagePath = storagePath;
  });

  afterEach(() => {
    config.storagePath = originalStoragePath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('ファイルが存在しない場合はデフォルト値で初期化される', () => {
    const storage = new Storage();
    expect(storage.isScheduled).toBe(false);
    expect(storage.lastTweetId).toBeNull();
    expect(storage.preAnnouncePostUrl).toBeNull();
    expect(storage.lastInviteUrl).toBeNull();
    expect(storage.confirmAnswered).toBe(false);
    expect(storage.preAnnounceMissed).toBe(false);
  });

  it('setter を呼ぶと即座にファイルへ保存される', () => {
    const storage = new Storage();
    storage.lastTweetId = '12345';

    const saved = JSON.parse(readFileSync(storagePath, 'utf-8'));
    expect(saved.lastTweetId).toBe('12345');
  });

  it('新しいインスタンスは保存済みの値を読み込む', () => {
    const first = new Storage();
    first.isScheduled = true;
    first.lastTweetId = '999';
    first.preAnnouncePostUrl = 'https://x.com/foo/status/999';
    first.lastInviteUrl = 'https://vrchat.com/i/abcdef';

    const second = new Storage();
    expect(second.isScheduled).toBe(true);
    expect(second.lastTweetId).toBe('999');
    expect(second.preAnnouncePostUrl).toBe('https://x.com/foo/status/999');
    expect(second.lastInviteUrl).toBe('https://vrchat.com/i/abcdef');
  });

  it('一部のフィールドのみ保存されていてもデフォルト値で補完される', () => {
    const first = new Storage();
    first.lastTweetId = '111';

    const second = new Storage();
    expect(second.lastTweetId).toBe('111');
    expect(second.isScheduled).toBe(false);
    expect(second.lastInviteUrl).toBeNull();
  });

  it('告知の値は本番とテストで別に持ち、テストで書いても本番の値は変わらない', () => {
    const first = new Storage();
    first.announcement(true).lastInviteUrl = 'https://vrchat.com/i/prod';
    first.announcement(false).lastInviteUrl = 'https://vrchat.com/i/test';
    first.announcement(false).lastTweetId = 'test-tweet';

    const second = new Storage();
    expect(second.lastInviteUrl).toBe('https://vrchat.com/i/prod');
    expect(second.announcement(true).lastInviteUrl).toBe('https://vrchat.com/i/prod');
    expect(second.announcement(false).lastInviteUrl).toBe('https://vrchat.com/i/test');
    expect(second.lastTweetId).toBeNull();
  });

  it('テストの組が無い以前の storage.json も読め、テストの値は空から始まる', () => {
    writeFileSync(storagePath, JSON.stringify({ isScheduled: true, lastInviteUrl: 'https://vrchat.com/i/prod' }));

    const storage = new Storage();
    expect(storage.isScheduled).toBe(true);
    expect(storage.announcement(true).lastInviteUrl).toBe('https://vrchat.com/i/prod');
    expect(storage.announcement(false).lastInviteUrl).toBeNull();
  });
});
