import { formatDateKey, formatMeetupDate, nextDateKeyForMonthDay, parseDateKey } from '../../shared/meetup-dates';
import { weightedLength, X_MAX_WEIGHT } from '../lt/index';
import { Notice, NOTICE_TARGET_LABELS, NOTICE_TARGETS, NoticeTarget } from './types';

/*
 * 予約した告知の、日時の読み書きと文面の決まり。
 * いつもの告知（事前告知・開催告知・LT の告知）とは別に、決めた日時に 1 回だけ出す告知を扱う。
 */

/** VRChat グループの掲示板のタイトルの上限。 */
export const VRCHAT_TITLE_MAX = 64;
/** 本文の上限。Discord のメッセージ（2000 文字）に、ロールへのメンションを足しても収まる長さ。 */
export const NOTICE_TEXT_MAX = 1800;

const pad = (n: number) => String(n).padStart(2, '0');

function withTime(dateKey: string | null, hour: number, minute: number): Date | null {
  const date = dateKey ? parseDateKey(dateKey) : null;
  if (!date || hour > 23 || minute > 59) return null;
  date.setHours(hour, minute, 0, 0);
  return date;
}

/**
 * 「12/25 20:00」か「2026-12-25 20:00」を日時にする。読めなければ null。
 * 月/日だけの指定は、今日以降で最初に来るその日にする。
 */
export function parseWhen(input: string, now: Date = new Date()): Date | null {
  const text = input.trim().replace(/\s+/g, ' ');
  const full = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2}) (\d{1,2}):(\d{2})$/.exec(text);
  if (full) {
    return withTime(`${full[1]}-${pad(Number(full[2]))}-${pad(Number(full[3]))}`, Number(full[4]), Number(full[5]));
  }
  const short = /^(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})$/.exec(text);
  if (short) {
    return withTime(nextDateKeyForMonthDay(Number(short[1]), Number(short[2]), now), Number(short[3]), Number(short[4]));
  }
  return null;
}

/** 日時を「12月25日(金) 20:00」形式にする。 */
export function formatWhen(date: Date): string {
  return `${formatMeetupDate(formatDateKey(date))} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** その出し先に出す日時（ISO 形式）。出し先だけの日時が無ければ、告知の日時。 */
export function atOf(notice: Pick<Notice, 'at' | 'atByTarget'>, target: NoticeTarget): string | null {
  return notice.atByTarget?.[target] ?? notice.at;
}

/** 出し先ごとに日時を分けているか。 */
export function isStaggered(notice: Pick<Notice, 'atByTarget'>): boolean {
  return Object.keys(notice.atByTarget ?? {}).length > 0;
}

/** 出し先ごとの日時を、レコードに入れる形（いちばん早い日時と、それと違う出し先の日時）にする。 */
export function splitTimes(times: Partial<Record<NoticeTarget, string>>): Pick<Notice, 'at'> & Required<Pick<Notice, 'atByTarget'>> {
  const entries = Object.entries(times) as [NoticeTarget, string][];
  const at = entries.map(([, time]) => time).sort()[0] ?? null;
  return { at, atByTarget: Object.fromEntries(entries.filter(([, time]) => time !== at)) };
}

/** まだ出していない出し先（出せなかった出し先も含む）。 */
export function unpostedTargets(notice: Pick<Notice, 'targets' | 'results'>): NoticeTarget[] {
  return notice.targets.filter(target => !notice.results[target]?.ref);
}

/** これから時刻が来たら自動で出す出し先。一度出そうとして出せなかった出し先は、自動では出し直さないので含まない。 */
export function waitingTargets(notice: Pick<Notice, 'targets' | 'results'>): NoticeTarget[] {
  return notice.targets.filter(target => !notice.results[target]);
}

/** 「今すぐ出す」ボタンで出し直す出し先。まだ時刻を待っている出し先があれば、それには触らず、出せなかった出し先だけにする。 */
export function retryTargets(notice: Pick<Notice, 'status' | 'targets' | 'results'>): NoticeTarget[] {
  if (notice.status === 'failed' || notice.status === 'missed') return unpostedTargets(notice);
  if (notice.status !== 'scheduled') return [];
  return unpostedTargets(notice).filter(target => notice.results[target]);
}

/**
 * 告知の日時の見せ方。下書きでまだ決めていなければ「日時未定」。
 * 出し先ごとに分けていれば、「12月25日(金) 19:00（X）／12月25日(金) 21:00（VRChat グループ）」のように早い順に並べる。
 */
export function whenLabel(notice: Pick<Notice, 'at' | 'atByTarget' | 'targets'>, targets: readonly NoticeTarget[] = notice.targets): string {
  if (!isStaggered(notice)) return notice.at ? formatWhen(new Date(notice.at)) : '日時未定';
  const byTime = new Map<string, string[]>();
  for (const target of NOTICE_TARGETS) {
    const at = targets.includes(target) ? atOf(notice, target) : null;
    if (at) byTime.set(at, [...(byTime.get(at) ?? []), NOTICE_TARGET_LABELS[target]]);
  }
  return [...byTime].sort(([a], [b]) => a.localeCompare(b)).map(([at, labels]) => `${formatWhen(new Date(at))}（${labels.join('・')}）`).join('／');
}

/** 日時を、入力し直せる「2026-12-25 20:00」形式にする（日時を変えるモーダルの初期値）。 */
export function formatWhenInput(date: Date): string {
  return `${formatDateKey(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** X に出す本文。X 用の本文が無ければ、本文をそのまま使う。 */
export function xTextOf(notice: Pick<Notice, 'text' | 'xText'>): string {
  return notice.xText || notice.text;
}

/** VRChat グループ用の本文は、足す前のレコードや呼び出しでは無いことがある。 */
type MaybeVrchatText = { vrchatText?: string | null };

/** VRChat グループに出す本文。VRChat グループ用の本文が無ければ、本文をそのまま使う。 */
export function vrchatTextOf(notice: Pick<Notice, 'text'> & MaybeVrchatText): string {
  return notice.vrchatText || notice.text;
}

/** VRChat グループの掲示板のタイトル。指定が無ければ、VRChat グループに出す本文の 1 行目を上限に合わせて使う。 */
export function vrchatTitleOf(notice: Pick<Notice, 'text' | 'vrchatTitle'> & MaybeVrchatText): string {
  if (notice.vrchatTitle) return notice.vrchatTitle;
  const first = vrchatTextOf(notice).split('\n').find(line => line.trim() !== '')?.trim() ?? '';
  return first.length > VRCHAT_TITLE_MAX ? `${first.slice(0, VRCHAT_TITLE_MAX - 1)}…` : first;
}

/** 文面と出し先の組み合わせで、このままでは出せない理由。問題が無ければ空。 */
export function contentProblems(notice: Pick<Notice, 'text' | 'xText' | 'vrchatTitle' | 'targets'> & MaybeVrchatText): string[] {
  const problems: string[] = [];
  const has = (target: NoticeTarget) => notice.targets.includes(target);
  if (notice.targets.length === 0) problems.push('出し先を 1 つ以上選んでください（x・discord・vrchat）。');
  if (notice.text.trim() === '') problems.push('本文が空です。');
  if (notice.text.length > NOTICE_TEXT_MAX) problems.push(`本文が長すぎます（${notice.text.length} 文字）。${NOTICE_TEXT_MAX} 文字以下にしてください。`);
  if (has('x')) {
    const weight = weightedLength(xTextOf(notice));
    if (weight > X_MAX_WEIGHT) {
      problems.push(
        `X に出す文面が長すぎます（${weight} / ${X_MAX_WEIGHT}。日本語は 1 文字を 2 と数えます）。`
        + '「X 用の本文」に短い文面を書いてください。',
      );
    }
  }
  if (has('vrchat') && (notice.vrchatText?.length ?? 0) > NOTICE_TEXT_MAX) {
    problems.push(`VRChat グループ用の本文が長すぎます（${notice.vrchatText!.length} 文字）。${NOTICE_TEXT_MAX} 文字以下にしてください。`);
  }
  if (has('vrchat') && (notice.vrchatTitle?.length ?? 0) > VRCHAT_TITLE_MAX) {
    problems.push(`VRChat グループのタイトルが長すぎます（${notice.vrchatTitle!.length} 文字）。${VRCHAT_TITLE_MAX} 文字以下にしてください。`);
  }
  return problems;
}
