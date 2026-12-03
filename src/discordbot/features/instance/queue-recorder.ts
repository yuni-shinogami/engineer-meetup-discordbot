import { appendFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { config } from '../../config';
import { formatDateKey } from '../../shared/meetup-dates';
import { getInstanceStatus } from '../../../vrchat/createInstance';
import { instanceNameOf, readLatest } from './vrc-launcher';

/**
 * 本番の最新のインスタンスの待機列と人数を 1 分おきに記録する。engineer-meetup-analytics が取り込んで、
 * 満員だった時間や並んだ人数を回ごとに見られるようにする（analytics-export の queue）。
 * 記録するのは人数だけで、誰が並んだかは VRChat も返さない。
 */

const MINUTE_MS = 60 * 1000;
/** 作ってからこの時間を過ぎたインスタンスは記録しない（前の回のインスタンスを問い合わせ続けない）。集会は 22 時から翌 2 時ごろまで */
const RECORD_HOURS = 12;

/** 1 分ごとの記録（ファイルの 1 行）。 */
export interface QueueSample {
  at: string;
  queueEnabled: boolean | null;
  queueSize: number;
  userCount: number;
  capacity: number | null;
}

/** 閉じられたのを確かめたインスタンス。もう問い合わせない */
const closedInstances = new Set<string>();

/**
 * 記録するファイル。インスタンスを作った日とインスタンス名（location の `:` と最初の `~` の間の番号。ボタンと同じ）ごとに 1 つ
 * （1 行に 1 回分の JSON）。latest.json の instance_id は `~group(...)` まで含むので使わない。
 */
export function queueFileName(createdAt: Date, instanceName: string): string {
  return `${formatDateKey(createdAt)}-${instanceName}.jsonl`;
}

/**
 * 1 回分を記録する。記録したら 'recorded'、閉じられていたら記録して 'closed'、
 * 記録するインスタンスが無ければ（まだ無い・作ってから時間がたった・閉じた後）'idle'。
 */
export async function recordQueueOnce(now = new Date()): Promise<'recorded' | 'closed' | 'idle'> {
  const latest = readLatest(true);
  const name = latest ? instanceNameOf(latest.location) : '';
  if (!latest || closedInstances.has(name)) return 'idle';
  const createdAt = new Date(latest.created_at);
  if (now.getTime() - createdAt.getTime() > RECORD_HOURS * 60 * MINUTE_MS) return 'idle';

  const status = await getInstanceStatus(latest.location);
  const sample: QueueSample = {
    at: now.toISOString(),
    queueEnabled: status.queueEnabled,
    queueSize: status.queueSize,
    userCount: status.userCount,
    capacity: status.capacity,
  };
  mkdirSync(config.queueDir, { recursive: true });
  appendFileSync(join(config.queueDir, queueFileName(createdAt, name)), `${JSON.stringify(sample)}\n`);
  if (status.closedAt) {
    closedInstances.add(name);
    return 'closed';
  }
  return 'recorded';
}

/** 起動したら 1 分おきに記録を始める。失敗は続けて同じ理由なら 1 度だけログに出す（ゲートウェイが止まっていると毎分失敗するため）。 */
export function startQueueRecorder(): void {
  let lastError = '';
  const tick = async () => {
    try {
      await recordQueueOnce();
      lastError = '';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) console.error('待機列の記録に失敗しました:', message);
      lastError = message;
    }
  };
  setInterval(() => void tick(), MINUTE_MS).unref();
  console.log('Queue recorder is active.');
}

/** テスト用。閉じたインスタンスの控えを空にする */
export function resetClosedInstances(): void {
  closedInstances.clear();
}
