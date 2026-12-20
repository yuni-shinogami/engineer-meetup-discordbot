import type { BoardRef, Shift } from '../store';

/**
 * テスト用の、ファイルに書かないシフトのストア（ShiftStore と同じ操作を持つ）。
 * `vi.mock('../store', async () => ({ shiftStore: (await import('./fake-store')).fakeStore }))` で差し替え、
 * テストの前に reset() で空にする。
 */
export const fakeStore = {
  shifts: new Map<string, Shift>(),
  wishes: new Map<string, string[]>(),
  open: new Set<string>(),
  names: new Map<string, string>(),
  board: null as BoardRef | null,

  reset(): void {
    this.shifts.clear();
    this.wishes.clear();
    this.open.clear();
    this.names.clear();
    this.board = null;
  },

  get(date: string): Shift | undefined {
    return this.shifts.get(date);
  },
  set(date: string, userId: string, assignedBy: string): Shift {
    const shift = { userId, assignedBy, assignedAt: 't' };
    this.shifts.set(date, shift);
    return shift;
  },
  clear(date: string): boolean {
    return this.shifts.delete(date);
  },
  wishesOn(date: string): string[] {
    return [...(this.wishes.get(date) ?? [])];
  },
  toggleWish(date: string, userId: string): boolean {
    const current = this.wishes.get(date) ?? [];
    const wishing = !current.includes(userId);
    const next = wishing ? [...current, userId] : current.filter(id => id !== userId);
    if (next.length) this.wishes.set(date, next);
    else this.wishes.delete(date);
    return wishing;
  },
  openDates(): string[] {
    return [...this.open].sort();
  },
  isOpen(date: string): boolean {
    return this.open.has(date);
  },
  addOpenDates(dates: readonly string[]): void {
    for (const date of dates) this.open.add(date);
  },
  closeDate(date: string): boolean {
    return this.open.delete(date);
  },
  knownDates(): string[] {
    return [...new Set([...this.open, ...this.shifts.keys(), ...this.wishes.keys()])].sort();
  },
  rememberName(userId: string, name: string): void {
    this.names.set(userId, name);
  },
  hasName(userId: string): boolean {
    return this.names.has(userId);
  },
  nameOf(userId: string): string {
    return this.names.get(userId) ?? userId;
  },
};
