import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const mocks = vi.hoisted(() => ({
  readLatest: vi.fn(),
  getInstanceStatus: vi.fn(),
  config: { queueDir: '' },
}));

vi.mock('../../../config', () => ({ config: mocks.config }));
vi.mock('../vrc-launcher', () => ({
  readLatest: mocks.readLatest,
  instanceNameOf: (location: string) => location.split(':')[1]?.split('~')[0] ?? '',
}));
vi.mock('../../../../vrchat/createInstance', () => ({ getInstanceStatus: mocks.getInstanceStatus }));

import { queueFileName, recordQueueOnce, resetClosedInstances } from '../queue-recorder';

const LOCATION = 'wrld_585f45ea-c6a6-4ba5-ad6a-188dd822f574:86674~group(grp_5a802e77-a436-491a-9edb-39fca4ff7805)~groupAccessType(plus)~region(jp)';
const CREATED = new Date(2026, 11, 4, 21, 30);
const OPEN = { queueEnabled: true, queueSize: 2, userCount: 80, capacity: 80, closedAt: null };

function lines(): unknown[] {
  return readFileSync(join(mocks.config.queueDir, queueFileName(CREATED, '86674')), 'utf-8')
    .trim().split('\n').map(line => JSON.parse(line));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetClosedInstances();
  mocks.config.queueDir = mkdtempSync(join(tmpdir(), 'queue-test-'));
  mocks.readLatest.mockReturnValue({ location: LOCATION, instance_id: LOCATION.split(':')[1], created_at: CREATED.toISOString() });
  mocks.getInstanceStatus.mockResolvedValue(OPEN);
});

afterEach(() => {
  rmSync(mocks.config.queueDir, { recursive: true, force: true });
});

describe('recordQueueOnce', () => {
  it('本番の最新のインスタンスの待機列と人数を、作った日とインスタンス名（番号）ごとのファイルに 1 行ずつ足す', async () => {
    await recordQueueOnce(new Date(2026, 11, 4, 22, 0));
    await recordQueueOnce(new Date(2026, 11, 4, 22, 1));

    expect(mocks.readLatest).toHaveBeenCalledWith(true);
    expect(mocks.getInstanceStatus).toHaveBeenCalledWith(LOCATION);
    expect(queueFileName(CREATED, '86674')).toBe('2026-12-04-86674.jsonl');
    expect(lines()).toEqual([
      { at: new Date(2026, 11, 4, 22, 0).toISOString(), queueEnabled: true, queueSize: 2, userCount: 80, capacity: 80 },
      { at: new Date(2026, 11, 4, 22, 1).toISOString(), queueEnabled: true, queueSize: 2, userCount: 80, capacity: 80 },
    ]);
  });

  it('本番のインスタンスがまだ無ければ何もしない', async () => {
    mocks.readLatest.mockReturnValue(null);

    expect(await recordQueueOnce()).toBe('idle');
    expect(mocks.getInstanceStatus).not.toHaveBeenCalled();
  });

  it('作ってから 12 時間を過ぎたインスタンスは問い合わせない', async () => {
    expect(await recordQueueOnce(new Date(2026, 11, 5, 9, 31))).toBe('idle');
    expect(mocks.getInstanceStatus).not.toHaveBeenCalled();
  });

  it('閉じられたら、その回を最後に問い合わせない', async () => {
    mocks.getInstanceStatus.mockResolvedValueOnce({ ...OPEN, userCount: 0, queueSize: 0, closedAt: '2026-12-04T17:00:00Z' });

    expect(await recordQueueOnce(new Date(2026, 11, 5, 2, 0))).toBe('closed');
    expect(await recordQueueOnce(new Date(2026, 11, 5, 2, 1))).toBe('idle');
    expect(mocks.getInstanceStatus).toHaveBeenCalledTimes(1);
    expect(lines()).toHaveLength(1);
  });

  it('問い合わせに失敗したら書かずに例外を返す（次の回にまた試す）', async () => {
    mocks.getInstanceStatus.mockRejectedValue(new Error('gateway down'));

    await expect(recordQueueOnce(new Date(2026, 11, 4, 22, 0))).rejects.toThrow('gateway down');
    expect(readdirSync(mocks.config.queueDir)).toEqual([]);
  });
});
