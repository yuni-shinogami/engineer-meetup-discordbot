import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { buildCustomId, parseCustomId } from '../../src/discordbot/interactions';

/*
 * CustomId.lean（証明済みのモデル）と TS の実装に同じランダム入力を与え、答えが一致するかを見る。
 * Lean 側は `lake build` で作った実行ファイルを使う（npm run verify:lean）。
 */

const BIN = join(__dirname, '.lake/build/bin/customid');
const CASES = 5000;

/** 再現できるように種を固定した乱数（mulberry32） */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// コロンを多めに入れ、UTF-16 で 2 つに数える絵文字も混ぜる。改行とタブは行の区切りに使うので入れない
const ALPHABET = ['a', 'b', '1', '_', '~', ':', ':', ':', 'あ', '🎉'];

function randomString(rand: () => number, maxLength: number): string {
  const length = Math.floor(rand() * (maxLength + 1));
  let s = '';
  for (let i = 0; i < length; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

function runLean(mode: 'parse' | 'build', lines: string[]): string[] {
  const out = execFileSync(BIN, [mode], { input: lines.map(line => `${line}\n`).join(''), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\n').slice(0, lines.length);
}

describe.skipIf(!existsSync(BIN))('customId: Lean のモデルとの突き合わせ', () => {
  it('parseCustomId の結果が一致する', () => {
    const rand = random(1);
    const ids = Array.from({ length: CASES }, () => randomString(rand, 12));
    const lean = runLean('parse', ids);
    ids.forEach((id, i) => {
      const { key, args } = parseCustomId(id);
      expect([key, ...args].join('\t'), `入力: ${JSON.stringify(id)}`).toBe(lean[i]);
    });
  });

  it('buildCustomId が受け付けるかどうかが一致する', () => {
    const rand = random(2);
    const cases = Array.from({ length: CASES }, () => {
      // 半分は実際のキーに近い namespace:action にする
      const key = rand() < 0.5 ? `${randomString(rand, 3).replace(/:/g, '')}:${randomString(rand, 3).replace(/:/g, '')}` : randomString(rand, 6);
      const args = Array.from({ length: Math.floor(rand() * 4) }, () => randomString(rand, rand() < 0.1 ? 60 : 8));
      return { key, args };
    });
    const lean = runLean('build', cases.map(({ key, args }) => [key, ...args].join('\t')));

    const seen = new Set<string>();
    cases.forEach(({ key, args }, i) => {
      let ts: string;
      try {
        buildCustomId(key, ...args);
        ts = 'ok';
      } catch (error) {
        ts = error instanceof Error && error.message.includes('100 文字') ? 'too-long' : 'no-roundtrip';
      }
      seen.add(ts);
      expect(ts, `入力: ${JSON.stringify({ key, args })}`).toBe(lean[i]);
    });
    // 3 通りの答えがどれも出ていること（入力の作り方が偏っていないかの確認）
    expect([...seen].sort()).toEqual(['no-roundtrip', 'ok', 'too-long']);
  });
});
