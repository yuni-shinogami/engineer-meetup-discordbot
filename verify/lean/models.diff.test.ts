import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { buildXAnnounceText } from '../../src/discordbot/features/lt/announce-text';
import { instanceNameOf } from '../../src/discordbot/features/instance/vrc-launcher';

/*
 * InstanceName.lean・XAnnounce.lean（証明済みのモデル）と TS の実装に同じランダム入力を与え、答えが一致するかを見る。
 */

const BIN = join(__dirname, '.lake/build/bin/customid');
const CASES = 3000;

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomString(rand: () => number, alphabet: string[], maxLength: number): string {
  const length = Math.floor(rand() * (maxLength + 1));
  let s = '';
  for (let i = 0; i < length; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
  return s;
}

function runLean(args: string[], lines: string[]): string[] {
  const out = execFileSync(BIN, args, { input: lines.map(line => `${line}\n`).join(''), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\n').slice(0, lines.length);
}

/** 食い違った入力を集める。最初のいくつかだけをメッセージに出す */
function compare<T>(inputs: T[], ts: (input: T) => string, lean: string[]): T[] {
  return inputs.filter((input, i) => ts(input) !== lean[i]);
}

describe.skipIf(!existsSync(BIN))('Lean のモデルとの突き合わせ', () => {
  it('instanceNameOf', () => {
    const rand = random(3);
    const alphabet = ['w', 'r', 'l', 'd', '_', '1', ':', ':', '~', '~', '(', ')', 'あ'];
    const locations = Array.from({ length: CASES }, () => randomString(rand, alphabet, 20));
    const mismatches = compare(locations, instanceNameOf, runLean(['instance'], locations));
    expect(mismatches.slice(0, 5)).toEqual([]);
  });

  it('buildXAnnounceText', () => {
    const template = readFileSync(join(__dirname, '../../src/x/assets/lt_announce_template.txt'), 'utf-8').trim();
    const templatePath = join(mkdtempSync(join(tmpdir(), 'xannounce-')), 'template.txt');
    writeFileSync(templatePath, template);

    const rand = random(4);
    // `$` と絵文字（UTF-16 で 2 つ分）を混ぜる。タブと改行は行の区切りに使うので入れない
    const alphabet = ['a', 'Z', '1', ' ', 'あ', '漢', 'さ', 'ん', '$', '&', '`', "'", '{', '}', '🎉', 'ｱ'];
    const cases = Array.from({ length: CASES }, () => ({
      speakerName: randomString(rand, alphabet, 50),
      xAccount: rand() < 0.5 ? randomString(rand, ['a', 'Z', '1', '_'], 15) : '',
      title: randomString(rand, alphabet, rand() < 0.3 ? 100 : 20),
    }));
    const lean = runLean(['x', templatePath], cases.map(c => ['今週', c.speakerName, c.xAccount, c.title].join('\t')));
    const ts = (c: typeof cases[number]) => buildXAnnounceText(
      { speakerName: c.speakerName, xAccount: c.xAccount || null, title: c.title, eventDate: null },
      template,
    ).replace(/\n/g, '\u0001');
    const mismatches = compare(cases, ts, lean);
    expect(mismatches.slice(0, 3), `食い違い ${mismatches.length} 件`).toEqual([]);
  });
});
