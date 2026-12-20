import fs from 'fs';
import path from 'path';
import { config } from '../../config';

/** 1 日分のシフト（その開催日の主催の担当）。 */
export interface Shift {
  /** 担当する人の Discord のユーザー ID */
  userId: string;
  /** 登録した人。自分で入ったときは userId と同じ、運営が /shift set で入れたときはその運営 */
  assignedBy: string;
  assignedAt: string;
}

interface ShiftStoreData {
  /** 開催日（'YYYY-MM-DD'）ごとの担当。担当は 1 日に 1 人 */
  shifts: Record<string, Shift>;
}

/**
 * スタッフのシフトの永続化。週次状態（storage.ts）とは寿命が違うのでファイルを分けている。
 * cron と interaction から同時に読み書きされうるため、tmp への書き出し → rename で原子的に差し替える。
 */
export class ShiftStore {
  private data: ShiftStoreData;

  constructor(private readonly storePath: string = config.shiftStorePath) {
    this.data = this.load();
  }

  private load(): ShiftStoreData {
    if (!fs.existsSync(this.storePath)) return { shifts: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf-8')) as Partial<ShiftStoreData>;
      return { shifts: parsed.shifts && typeof parsed.shifts === 'object' ? parsed.shifts : {} };
    } catch (e) {
      console.error('Failed to load shift store:', e);
      return { shifts: {} };
    }
  }

  private save(): void {
    const dir = path.dirname(this.storePath);
    if (dir && dir !== '.' && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.storePath);
  }

  get(date: string): Shift | undefined {
    return this.data.shifts[date];
  }

  /** その日の担当を決める。先に入っていた人がいれば入れ替える。 */
  set(date: string, userId: string, assignedBy: string, now: Date = new Date()): Shift {
    const shift: Shift = { userId, assignedBy, assignedAt: now.toISOString() };
    this.data.shifts[date] = shift;
    this.save();
    return shift;
  }

  /** その日の担当を外す。外したら true、もともと誰もいなければ false。 */
  clear(date: string): boolean {
    if (!this.data.shifts[date]) return false;
    delete this.data.shifts[date];
    this.save();
    return true;
  }
}

/** プロセス全体で共有するシフトのストア。 */
export const shiftStore = new ShiftStore();
