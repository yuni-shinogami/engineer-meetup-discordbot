import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../../config', () => ({ config: { shiftStorePath: '/nonexistent/shifts.json' } }));

import { ShiftStore } from '../store';
import { shiftFeature } from '../feature';

let dir: string;
let storePath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shift-store-'));
  storePath = path.join(dir, 'state', 'shifts.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('担当', () => {
  it('担当を決めると、読み直しても残っている。同じ日に決め直すと入れ替わる', () => {
    const store = new ShiftStore(storePath);
    store.set('2026-12-25', 'u1', 'owner', new Date('2026-12-21T03:00:00Z'));
    expect(new ShiftStore(storePath).get('2026-12-25')).toEqual({
      userId: 'u1',
      assignedBy: 'owner',
      assignedAt: '2026-12-21T03:00:00.000Z',
    });
    store.set('2026-12-25', 'u2', 'operator');
    expect(store.get('2026-12-25')).toMatchObject({ userId: 'u2', assignedBy: 'operator' });
  });

  it('外すと消え、もともといない日は false を返す', () => {
    const store = new ShiftStore(storePath);
    store.set('2026-12-25', 'u1', 'owner');
    expect(store.clear('2026-12-25')).toBe(true);
    expect(store.clear('2026-12-25')).toBe(false);
    expect(new ShiftStore(storePath).get('2026-12-25')).toBeUndefined();
  });
});

describe('希望', () => {
  it('押した順に並び、もう一度押した人だけ外れる。読み直しても残っている', () => {
    const store = new ShiftStore(storePath);
    expect(store.toggleWish('2026-12-25', 'u1')).toBe(true);
    expect(store.toggleWish('2026-12-25', 'u2')).toBe(true);
    expect(store.toggleWish('2026-12-25', 'u1')).toBe(false);
    expect(new ShiftStore(storePath).wishesOn('2026-12-25')).toEqual(['u2']);
    expect(store.wishesOn('2027-01-08')).toEqual([]);
  });

  it('表示名を控え、控えの無い人はユーザー ID で出す', () => {
    const store = new ShiftStore(storePath);
    store.rememberName('u1', 'ありす');
    expect(new ShiftStore(storePath).nameOf('u1')).toBe('ありす');
    expect(store.nameOf('u9')).toBe('u9');
  });
});

describe('募集', () => {
  it('募集する日を足すと早い順に並び、同じ日は重ならない。やめた日は外れる', () => {
    const store = new ShiftStore(storePath);
    store.addOpenDates(['2027-01-08', '2026-12-25']);
    store.addOpenDates(['2026-12-25', '2027-01-15']);
    expect(store.openDates()).toEqual(['2026-12-25', '2027-01-08', '2027-01-15']);
    expect(store.closeDate('2027-01-08')).toBe(true);
    expect(store.closeDate('2027-01-08')).toBe(false);
    expect(new ShiftStore(storePath).openDates()).toEqual(['2026-12-25', '2027-01-15']);
    expect(store.isOpen('2026-12-25')).toBe(true);
  });

  it('担当・希望・募集のどれかがある日をまとめて返す', () => {
    const store = new ShiftStore(storePath);
    store.addOpenDates(['2027-01-15']);
    store.set('2026-12-25', 'u1', 'owner');
    store.toggleWish('2027-01-08', 'u2');
    expect(store.knownDates()).toEqual(['2026-12-25', '2027-01-08', '2027-01-15']);
  });

  it('最後に出したシフト表を控える', () => {
    const store = new ShiftStore(storePath);
    expect(store.board).toBeNull();
    store.board = { channelId: 'ch', messageId: 'msg' };
    expect(new ShiftStore(storePath).board).toEqual({ channelId: 'ch', messageId: 'msg' });
  });
});

describe('前からあるファイル', () => {
  it('希望を集める形にする前のファイル（担当だけ）も読める', () => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify({ shifts: { '2026-12-25': { userId: 'u1', assignedBy: 'u1', assignedAt: 't' } } }));
    const store = new ShiftStore(storePath);
    expect(store.get('2026-12-25')?.userId).toBe('u1');
    expect(store.openDates()).toEqual([]);
    expect(store.wishesOn('2026-12-25')).toEqual([]);
    expect(store.board).toBeNull();
  });

  it('壊れたファイルは空として読む', () => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, '{ broken');
    expect(new ShiftStore(storePath).knownDates()).toEqual([]);
  });
});

// 機能のコマンドやボタンの一覧から、登録が漏れていないか
describe('shiftFeature', () => {
  it('/shift・シフト表のボタン・管理画面を持つ', () => {
    expect(shiftFeature.commands?.map(command => command.definition.name)).toEqual(['shift']);
    expect(Object.keys(shiftFeature.buttons ?? {})).toEqual(['shift:toggle']);
    expect(shiftFeature.web).toBeTypeOf('function');
  });
});
