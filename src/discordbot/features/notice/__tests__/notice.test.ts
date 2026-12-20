import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../config', () => ({ config: { meetupWeekday: 5, ltDateCandidates: 8 } }));
// LT の機能を丸ごと読み込まずに、文字数の数え方だけを本物で使う
vi.mock('../../lt/index', async () => {
  const actual = await vi.importActual<typeof import('../../lt/announce-text')>('../../lt/announce-text');
  return { weightedLength: actual.weightedLength, X_MAX_WEIGHT: actual.X_MAX_WEIGHT };
});

import { contentProblems, formatWhen, formatWhenInput, parseWhen, vrchatTextOf, vrchatTitleOf, xTextOf } from '../notice';

// 2026-12-21 は月曜
const NOW = new Date(2026, 11, 21, 10, 0);

describe('日時の読み取り', () => {
  it('月/日 時:分 は、今日以降で最初に来るその日にする', () => {
    expect(parseWhen('12/25 20:00', NOW)).toEqual(new Date(2026, 11, 25, 20, 0));
    expect(parseWhen('1/3 9:05', NOW)).toEqual(new Date(2027, 0, 3, 9, 5));
  });

  it('年から書いた日時も読める（区切りは - でも / でも）', () => {
    expect(parseWhen('2026-12-25 20:00', NOW)).toEqual(new Date(2026, 11, 25, 20, 0));
    expect(parseWhen(' 2027/1/3   21:30 ', NOW)).toEqual(new Date(2027, 0, 3, 21, 30));
  });

  it('読めない日時は null にする', () => {
    for (const text of ['明日の夜', '12/25', '20:00', '2/30 20:00', '12/25 24:00', '12/25 20:60', '2026-13-01 10:00']) {
      expect(parseWhen(text, NOW), text).toBeNull();
    }
  });

  it('日時を、見せる形と入力し直せる形にする', () => {
    const at = new Date(2026, 11, 25, 9, 5);
    expect(formatWhen(at)).toBe('12月25日(金) 09:05');
    expect(formatWhenInput(at)).toBe('2026-12-25 09:05');
    expect(parseWhen(formatWhenInput(at), NOW)).toEqual(at);
  });
});

describe('文面', () => {
  it('X 用の本文が無ければ、本文を X にも使う', () => {
    expect(xTextOf({ text: '本文', xText: null })).toBe('本文');
    expect(xTextOf({ text: '本文', xText: '短い本文' })).toBe('短い本文');
  });

  it('VRChat グループのタイトルが無ければ、本文の 1 行目を上限に合わせて使う', () => {
    expect(vrchatTitleOf({ text: '\n年末のお知らせ\n詳しくは…', vrchatTitle: null })).toBe('年末のお知らせ');
    expect(vrchatTitleOf({ text: 'あ'.repeat(100), vrchatTitle: null })).toBe(`${'あ'.repeat(63)}…`);
    expect(vrchatTitleOf({ text: '本文', vrchatTitle: 'タイトル' })).toBe('タイトル');
  });

  it('問題が無ければ何も返さない', () => {
    expect(contentProblems({ text: '年末はお休みです', xText: null, vrchatTitle: null, targets: ['x', 'discord', 'vrchat'] })).toEqual([]);
  });

  it('X に出す文面が上限を超えていたら断る（X に出さないなら長くてもよい）', () => {
    const long = 'あ'.repeat(141);
    expect(contentProblems({ text: long, xText: null, vrchatTitle: null, targets: ['x'] })).toHaveLength(1);
    expect(contentProblems({ text: long, xText: '短い本文', vrchatTitle: null, targets: ['x'] })).toEqual([]);
    expect(contentProblems({ text: long, xText: null, vrchatTitle: null, targets: ['discord'] })).toEqual([]);
  });

  it('出し先なし・空の本文・長すぎる本文は断る', () => {
    expect(contentProblems({ text: '本文', xText: null, vrchatTitle: null, targets: [] })).toHaveLength(1);
    expect(contentProblems({ text: '  ', xText: null, vrchatTitle: null, targets: ['discord'] })).toHaveLength(1);
    expect(contentProblems({ text: 'a'.repeat(1801), xText: null, vrchatTitle: null, targets: ['discord'] })).toHaveLength(1);
  });
});

describe('VRChat グループ用の本文', () => {
  it('無ければ本文を使い、あればそちらを使う（タイトルの初期値もそちらの 1 行目）', () => {
    expect(vrchatTextOf({ text: '本文', vrchatText: null })).toBe('本文');
    expect(vrchatTextOf({ text: '本文' })).toBe('本文');
    expect(vrchatTextOf({ text: '本文', vrchatText: 'VRChat の本文' })).toBe('VRChat の本文');
    expect(vrchatTitleOf({ text: 'Discord の 1 行目', vrchatText: 'VRChat の 1 行目\n続き', vrchatTitle: null })).toBe('VRChat の 1 行目');
  });

  it('長すぎたら断る（VRChat グループに出さないなら見ない）', () => {
    const long = 'a'.repeat(1801);
    expect(contentProblems({ text: '本文', xText: null, vrchatText: long, vrchatTitle: null, targets: ['vrchat'] })).toHaveLength(1);
    expect(contentProblems({ text: '本文', xText: null, vrchatText: long, vrchatTitle: null, targets: ['discord'] })).toEqual([]);
  });
});
