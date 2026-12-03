import { getInstanceStatus, type InstanceStatus } from '../../../vrchat/createInstance';
import { readLatest } from './vrc-launcher';

/**
 * インスタンスの待機列（満員のときに後から来た人が順番待ちに並べる）の状態を、運営向けの 1 行にする。
 * 待機列がオンでも、満員になるまでは VRChat の画面に何も出ない（「Join」が「Join Queue」に変わるのは満員のときだけ）ので、
 * /create-instance の結果と /status で確かめられるようにする。
 */
export function describeQueue(queueEnabled: boolean | null): string {
  if (queueEnabled === null) return '🚶 待機列: 不明（VRChat の応答に入っていませんでした）';
  return queueEnabled
    ? '🚶 待機列: ✅ オン（満員になったら、後から来た人は順番待ちに並べます）'
    : '🚶 待機列: ⚠️ オフ（満員になると、後から来た人は入れません）';
}

function describeStatus(status: InstanceStatus): string {
  const people = `在室 ${status.userCount}${status.capacity ? `/${status.capacity}` : ''} 人`;
  if (status.closedAt) return `🚶 待機列: インスタンスは閉じられています（${people}）`;
  if (status.queueEnabled === null) return `🚶 待機列: 不明（${people}）`;
  return status.queueEnabled
    ? `🚶 待機列: ✅ オン（${people}・並んでいる人 ${status.queueSize} 人）`
    : `🚶 待機列: ⚠️ オフ（${people}。満員になると、後から来た人は入れません）`;
}

/** 本番の最新のインスタンスの待機列を VRChat に問い合わせて、1 行にする（/status 用）。失敗しても例外にはしない。 */
export async function describeLatestQueue(): Promise<string> {
  const latest = readLatest(true);
  if (!latest) return '🚶 待機列: 本番のインスタンスがまだありません（/create-instance production:True で作成）';
  try {
    return `${describeStatus(await getInstanceStatus(latest.location))}　${latest.invite_url}`;
  } catch (error) {
    return `🚶 待機列: 確認できませんでした — ${error instanceof Error ? error.message : String(error)}`;
  }
}
