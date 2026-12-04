import { VRChatClient } from './client';

export interface InstanceInfo {
  location: string;
  instanceId: string;
  shortName: string | null;
  /** VRChat が待機列を有効にして作ったか（作成の応答の queueEnabled）。応答に無ければ null */
  queueEnabled: boolean | null;
}

/** インスタンスの今の状態。 */
export interface InstanceStatus {
  /** 満員のときに後から来た人が順番待ちに並べるか。応答に無ければ null */
  queueEnabled: boolean | null;
  /** 並んでいる人数 */
  queueSize: number;
  /** 在室人数 */
  userCount: number;
  /** 入れる上限の人数。応答に無ければ null */
  capacity: number | null;
  /** 閉じられていれば、その時刻 */
  closedAt: string | null;
  /** 招待URL（`https://vrchat.com/i/<shortName>`）に使う短い名前。応答に無ければ null */
  shortName: string | null;
}

/**
 * Group+ インスタンスを作る。
 * queueEnabled を true にすると、満員のときに後から来た人が順番待ち（キュー）に並べる。
 * 人数に余裕があるあいだは、並ばずにそのまま入れる。
 */
export async function createGroupPlusInstance(
  client: VRChatClient,
  worldId: string,
  groupId: string,
  region = 'jp',
  queueEnabled = true,
): Promise<InstanceInfo> {
  const { http } = client;
  const resp = await http.post('/instances', {
    worldId,
    type: 'group',
    region,
    ownerId: groupId,
    groupAccessType: 'plus',
    queueEnabled,
  });

  if (resp.status !== 200) {
    throw new Error(`インスタンス作成失敗 (${resp.status}): ${JSON.stringify(resp.data)}`);
  }

  const data = resp.data;
  const location: string = data.location ?? data.id;
  const instanceId: string = data.instanceId ?? location.split(':')[1]?.split('~')[0] ?? '';
  const shortName: string | null = data.shortName ?? null;
  // 頼んだ値（引数の queueEnabled）ではなく、VRChat が実際に作った設定を返す
  const created: boolean | null = typeof data.queueEnabled === 'boolean' ? data.queueEnabled : null;

  return { location, instanceId, shortName, queueEnabled: created };
}

/**
 * インスタンスの今の状態（待機列・並んでいる人数・在室人数）を取る。
 * ゲートウェイが GET /instances/* を許していなければ 403 になるので、それとわかるエラーにする。
 */
export async function fetchInstanceStatus(client: VRChatClient, location: string): Promise<InstanceStatus> {
  const resp = await client.http.get(`/instances/${location}`);
  if (resp.status === 403) {
    throw new Error('vrchat-gateway が Bot にインスタンス情報の取得（GET /instances/*）を許していません');
  }
  if (resp.status !== 200) {
    throw new Error(`インスタンス情報の取得失敗 (${resp.status}): ${JSON.stringify(resp.data)}`);
  }
  const data = resp.data;
  return {
    queueEnabled: typeof data.queueEnabled === 'boolean' ? data.queueEnabled : null,
    queueSize: Number(data.queueSize ?? 0),
    userCount: Number(data.userCount ?? data.n_users ?? 0),
    capacity: typeof data.capacity === 'number' ? data.capacity : null,
    closedAt: data.closedAt ?? null,
    shortName: data.shortName ?? null,
  };
}

export async function inviteSelf(
  client: VRChatClient,
  _currentUserId: string,
  worldId: string,
  instanceId: string,
): Promise<void> {
  const { http } = client;
  const resp = await http.post(`/invite/myself/to/${worldId}:${instanceId}`);
  if (resp.status !== 200) {
    throw new Error(`self-invite 失敗 (${resp.status}): ${JSON.stringify(resp.data)}`);
  }
}

export async function inviteUser(
  client: VRChatClient,
  userId: string,
  worldId: string,
  instanceId: string,
): Promise<void> {
  const { http } = client;
  const resp = await http.post(`/invite/${userId}`, {
    instanceId: `${worldId}:${instanceId}`,
  });
  if (resp.status !== 200) {
    throw new Error(`${userId} への招待失敗 (${resp.status}): ${JSON.stringify(resp.data)}`);
  }
}
