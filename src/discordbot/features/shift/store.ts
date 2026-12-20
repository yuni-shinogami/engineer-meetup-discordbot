import fs from 'fs';
import path from 'path';
import { config } from '../../config';

/** 1 日分のシフト（その開催日の主催の担当）。 */
export interface Shift {
  /** 担当する人の Discord のユーザー ID */
  userId: string;
  /** 決めた人。管理画面で承認したときは tailnet のログイン名、/shift set のときはその運営の Discord のユーザー ID */
  assignedBy: string;
  assignedAt: string;
}

/** 最後に出したシフト表のメッセージ。承認や募集の変更を、出してあるシフト表に反映するのに使う。 */
export interface BoardRef {
  channelId: string;
  messageId: string;
}

interface ShiftStoreData {
  /** 開催日（'YYYY-MM-DD'）ごとの、承認した担当。担当は 1 日に 1 人 */
  shifts: Record<string, Shift>;
  /** 開催日ごとの、希望を出している人（押した順）。主催がこの中から担当を承認する */
  wishes: Record<string, string[]>;
  /** 希望を募集している開催日。主催が管理画面で期間を決めて足す */
  openDates: string[];
  /** 希望を出した人・担当になった人の表示名（管理画面に名前で出すため） */
  names: Record<string, string>;
  board: BoardRef | null;
}

const emptyData = (): ShiftStoreData => ({ shifts: {}, wishes: {}, openDates: [], names: {}, board: null });

/**
 * スタッフのシフトの永続化。週次状態（storage.ts）とは寿命が違うのでファイルを分けている。
 * cron と interaction と管理画面から同時に読み書きされうるため、tmp への書き出し → rename で原子的に差し替える。
 */
export class ShiftStore {
  private data: ShiftStoreData;

  constructor(private readonly storePath: string = config.shiftStorePath) {
    this.data = this.load();
  }

  private load(): ShiftStoreData {
    if (!fs.existsSync(this.storePath)) return emptyData();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf-8')) as Partial<ShiftStoreData>;
      const record = <T>(value: unknown): Record<string, T> => (value && typeof value === 'object' ? value as Record<string, T> : {});
      // 希望を集める形にする前のファイルには、shifts しか無い
      return {
        shifts: record<Shift>(parsed.shifts),
        wishes: record<string[]>(parsed.wishes),
        openDates: Array.isArray(parsed.openDates) ? parsed.openDates : [],
        names: record<string>(parsed.names),
        board: parsed.board ?? null,
      };
    } catch (e) {
      console.error('Failed to load shift store:', e);
      return emptyData();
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

  /** その日の担当を決める。先に決まっていた人がいれば入れ替える。 */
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

  /** その日に希望を出している人（押した順）。 */
  wishesOn(date: string): string[] {
    return [...(this.data.wishes[date] ?? [])];
  }

  /** その日の希望を入れる・外す。入れたら true、外したら false。 */
  toggleWish(date: string, userId: string): boolean {
    const current = this.data.wishes[date] ?? [];
    const wishing = !current.includes(userId);
    const next = wishing ? [...current, userId] : current.filter(id => id !== userId);
    if (next.length > 0) this.data.wishes[date] = next;
    else delete this.data.wishes[date];
    this.save();
    return wishing;
  }

  /** 希望を募集している開催日（早い順）。 */
  openDates(): string[] {
    return [...this.data.openDates].sort();
  }

  isOpen(date: string): boolean {
    return this.data.openDates.includes(date);
  }

  /** 希望を募集する開催日を足す（もう募集している日はそのまま）。 */
  addOpenDates(dates: readonly string[]): void {
    this.data.openDates = [...new Set([...this.data.openDates, ...dates])].sort();
    this.save();
  }

  /** その日の募集をやめる。出ていた希望は残す。やめたら true、もともと募集していなければ false。 */
  closeDate(date: string): boolean {
    if (!this.isOpen(date)) return false;
    this.data.openDates = this.data.openDates.filter(d => d !== date);
    this.save();
    return true;
  }

  /** 担当・希望・募集のどれかがある開催日（早い順）。 */
  knownDates(): string[] {
    return [...new Set([...this.data.openDates, ...Object.keys(this.data.shifts), ...Object.keys(this.data.wishes)])].sort();
  }

  /** 表示名を控える。 */
  rememberName(userId: string, name: string): void {
    if (!name || this.data.names[userId] === name) return;
    this.data.names[userId] = name;
    this.save();
  }

  /** 表示名を控えてあるか。 */
  hasName(userId: string): boolean {
    return userId in this.data.names;
  }

  /** 控えてある表示名。無ければユーザー ID をそのまま返す。 */
  nameOf(userId: string): string {
    return this.data.names[userId] ?? userId;
  }

  get board(): BoardRef | null {
    return this.data.board;
  }

  set board(ref: BoardRef | null) {
    this.data.board = ref;
    this.save();
  }
}

/** プロセス全体で共有するシフトのストア。 */
export const shiftStore = new ShiftStore();
