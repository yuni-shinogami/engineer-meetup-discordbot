import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  readLatest: vi.fn(),
  getInstanceStatus: vi.fn(),
}));

vi.mock('../vrc-launcher', () => ({ readLatest: mocks.readLatest }));
vi.mock('../../../../vrchat/createInstance', () => ({ getInstanceStatus: mocks.getInstanceStatus }));

import { describeLatestQueue, describeQueue } from '../instance-queue';

const LOCATION = 'wrld_585f45ea-c6a6-4ba5-ad6a-188dd822f574:86674~group(grp_5a802e77-a436-491a-9edb-39fca4ff7805)~groupAccessType(plus)~region(jp)';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readLatest.mockReturnValue({ location: LOCATION, invite_url: 'https://vrchat.com/i/juv8n7r5' });
});

describe('describeQueue（/create-instance の結果）', () => {
  it('VRChat が作った設定をそのまま伝える', () => {
    expect(describeQueue(true)).toContain('✅ オン');
    expect(describeQueue(false)).toContain('⚠️ オフ');
    expect(describeQueue(null)).toContain('不明');
  });
});

describe('describeLatestQueue（/status）', () => {
  it('本番の最新のインスタンスを問い合わせ、待機列と人数を出す', async () => {
    mocks.getInstanceStatus.mockResolvedValue({ queueEnabled: true, queueSize: 3, userCount: 80, capacity: 80, closedAt: null });

    const line = await describeLatestQueue();

    expect(mocks.readLatest).toHaveBeenCalledWith(true);
    expect(mocks.getInstanceStatus).toHaveBeenCalledWith(LOCATION);
    expect(line).toContain('✅ オン');
    expect(line).toContain('在室 80/80 人');
    expect(line).toContain('並んでいる人 3 人');
    expect(line).toContain('https://vrchat.com/i/juv8n7r5');
  });

  it('オフなら、満員で入れなくなることを添える', async () => {
    mocks.getInstanceStatus.mockResolvedValue({ queueEnabled: false, queueSize: 0, userCount: 5, capacity: null, closedAt: null });

    const line = await describeLatestQueue();

    expect(line).toContain('⚠️ オフ');
    expect(line).toContain('在室 5 人');
  });

  it('閉じられたインスタンスはそう伝える', async () => {
    mocks.getInstanceStatus.mockResolvedValue({ queueEnabled: true, queueSize: 0, userCount: 0, capacity: 80, closedAt: '2026-12-03T15:00:00Z' });

    expect(await describeLatestQueue()).toContain('閉じられています');
  });

  it('問い合わせに失敗しても例外にせず、理由を出す', async () => {
    mocks.getInstanceStatus.mockRejectedValue(new Error('vrchat-gateway が Bot にインスタンス情報の取得（GET /instances/*）を許していません'));

    const line = await describeLatestQueue();

    expect(line).toContain('確認できませんでした');
    expect(line).toContain('GET /instances/*');
  });

  it('本番のインスタンスがまだ無ければ、作り方を案内する', async () => {
    mocks.readLatest.mockReturnValue(null);

    expect(await describeLatestQueue()).toContain('/create-instance production:True');
    expect(mocks.getInstanceStatus).not.toHaveBeenCalled();
  });
});
