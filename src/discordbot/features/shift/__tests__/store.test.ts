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

describe('ShiftStore', () => {
  it('担当を入れると、読み直しても残っている', () => {
    const store = new ShiftStore(storePath);
    store.set('2026-12-25', 'u1', 'u1', new Date('2026-12-21T03:00:00Z'));
    expect(new ShiftStore(storePath).get('2026-12-25')).toEqual({
      userId: 'u1',
      assignedBy: 'u1',
      assignedAt: '2026-12-21T03:00:00.000Z',
    });
  });

  it('同じ日に入れ直すと入れ替わる', () => {
    const store = new ShiftStore(storePath);
    store.set('2026-12-25', 'u1', 'u1');
    store.set('2026-12-25', 'u2', 'operator');
    expect(store.get('2026-12-25')).toMatchObject({ userId: 'u2', assignedBy: 'operator' });
  });

  it('外すと消え、もともといない日は false を返す', () => {
    const store = new ShiftStore(storePath);
    store.set('2026-12-25', 'u1', 'u1');
    expect(store.clear('2026-12-25')).toBe(true);
    expect(store.clear('2026-12-25')).toBe(false);
    expect(new ShiftStore(storePath).get('2026-12-25')).toBeUndefined();
  });

  it('壊れたファイルは空として読む', () => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, '{ broken');
    expect(new ShiftStore(storePath).get('2026-12-25')).toBeUndefined();
  });
});

// 機能のコマンドやボタンの一覧から、登録が漏れていないか
describe('shiftFeature', () => {
  it('/shift とシフト表のボタンを持つ', () => {
    expect(shiftFeature.commands?.map(command => command.definition.name)).toEqual(['shift']);
    expect(Object.keys(shiftFeature.buttons ?? {})).toEqual(['shift:toggle']);
  });
});
