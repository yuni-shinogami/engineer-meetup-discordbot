import { join } from 'path';
import { env } from './internal/util';
import { latestFileName, saveLatest } from './internal/state';
import { createGroupPlusInstance, fetchInstanceStatus, inviteSelf, type InstanceStatus } from './api/instance';
import { AuthError } from './api/auth';
import { withSession } from './session';
import { InviteOutcome, InviteTarget, inviteWithFriendCheck } from './actions/invite';

export { AuthError };
export type { InviteOutcome, InviteStatus, InviteTarget } from './actions/invite';
export type { InstanceStatus };

export interface CreateInstanceOptions {
  /** メインアカウント・`VRC_SUB_USER_ID` に加えて招待する相手。 */
  extraInvites?: InviteTarget[];
}

export interface CreateInstanceResult {
  inviteUrl: string;
  /** `wrld_...:<インスタンス名>~group(...)...` の形。`vrchat://launch?id=` に続けると直接入室できる。 */
  location: string;
  /** メインアカウント自身への self-invite を除いた、各招待先の結果。 */
  invites: InviteOutcome[];
  /** VRChat が待機列を有効にして作ったか（作成の応答から）。応答に無ければ null */
  queueEnabled: boolean | null;
}

export async function createInstance(
  isProd: boolean,
  stateDir: string,
  options: CreateInstanceOptions = {},
): Promise<CreateInstanceResult> {
  const worldId = env('WORLD_ID');
  const groupId = env('GROUP_ID');
  const region = env('INSTANCE_REGION', { required: false, default: 'jp' });
  // 満員のときに順番待ちに並べるようにする。うまくいかなければ INSTANCE_QUEUE=false で前の動き（並べない）に戻せる
  const queueEnabled = env('INSTANCE_QUEUE', { required: false, default: 'true' }).trim().toLowerCase() !== 'false';
  const subUserId = env('VRC_SUB_USER_ID');

  // テストのインスタンスは別のファイルに控え、本番のインスタンスのボタンや告知を古くしない
  const stateFile = join(stateDir, latestFileName(isProd));

  return withSession(async ({ client, user }) => {
    const instance = await createGroupPlusInstance(client, worldId, groupId, region, queueEnabled);
    console.log(
      `[createInstance] created instance: ${instance.location} (short_name: ${instance.shortName}, queue: ${queueEnabled})`,
    );

    const launchUrl = `https://vrchat.com/home/launch?worldId=${worldId}&instanceId=${instance.instanceId}`;

    // 招待より先に保存する。招待に失敗しただけでインスタンス情報が残らないと、
    // VRChat 上には立っているのに /post-announcement が「未作成」で落ちる。
    const state = saveLatest(stateFile, {
      worldId,
      instanceId: instance.instanceId,
      location: instance.location,
      launchUrl,
      shortName: instance.shortName,
    });
    console.log(`[createInstance] saved state -> ${stateFile}`);

    let selfInviteError: string | null = null;
    try {
      await inviteSelf(client, user.userId, worldId, instance.instanceId);
      console.log('[createInstance] self-invite sent');
    } catch (e) {
      // self-invite が落ちてもインスタンスは使える。招待URLで入れるので続行する。
      selfInviteError = e instanceof Error ? e.message : String(e);
      console.error('[createInstance] self-invite failed:', e);
    }

    const targets = dedupeTargets([
      { userId: subUserId, label: 'サブアカウント' },
      ...(options.extraInvites ?? []),
    ]);

    // レートリミットを踏まないよう逐次で送る
    const invites: InviteOutcome[] = [];
    for (const target of targets) {
      // 担当者がメインアカウント本人のことがある。自分自身とはフレンドになれないので
      // フレンド確認には回さず、済ませてある self-invite の結果をそのまま報告する。
      if (target.userId === user.userId) {
        invites.push(
          selfInviteError === null
            ? { ...target, status: 'sent' }
            : { ...target, status: 'failed', error: selfInviteError },
        );
        continue;
      }
      invites.push(await inviteWithFriendCheck(client, target, worldId, instance.instanceId));
    }

    return { inviteUrl: state.invite_url, location: state.location, invites, queueEnabled: instance.queueEnabled };
  });
}

/**
 * 作成済みのインスタンスへ、あとから 1 人招待する（「📨 自分に招待」ボタン）。
 * 相手がメインアカウント本人なら、フレンドの確認はせずに self-invite する（自分自身とはフレンドになれない）。
 */
export async function inviteToInstance(
  worldId: string,
  instanceId: string,
  target: InviteTarget,
): Promise<InviteOutcome> {
  return withSession(async ({ client, user }) => {
    if (target.userId !== user.userId) {
      return inviteWithFriendCheck(client, target, worldId, instanceId);
    }
    try {
      await inviteSelf(client, user.userId, worldId, instanceId);
      return { ...target, status: 'sent' };
    } catch (e) {
      return { ...target, status: 'failed', error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/** インスタンスの今の状態（待機列・並んでいる人数・在室人数）を VRChat に問い合わせる（/status）。 */
export async function getInstanceStatus(location: string): Promise<InstanceStatus> {
  return withSession(({ client }) => fetchInstanceStatus(client, location));
}

/** 同じ相手へ二重に送らないようにする（担当者がサブアカウント本人のケースがある）。 */
function dedupeTargets(targets: InviteTarget[]): InviteTarget[] {
  const seen = new Set<string>();
  return targets.filter(target => {
    if (!target.userId || seen.has(target.userId)) return false;
    seen.add(target.userId);
    return true;
  });
}
