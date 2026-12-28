import fs from 'fs';
import { Server } from 'http';
import path from 'path';
import { Client } from 'discord.js';
import { AdminWebHandler, AdminWebRequest, BadRequest, createAdminWebServer, readJson, sendJson, sendPage } from '../../shared/admin-web';
import {
  atOf, contentProblems, formatWhen, formatWhenInput, isStaggered, NOTICE_TEXT_MAX, parseWhen, retryTargets, splitTimes, VRCHAT_TITLE_MAX, waitingTargets, whenLabel,
} from './notice';
import { postNotice, postNoticeTest } from './post';
import { NOTICE_IMAGE_MAX_BYTES, NoticeImageError, noticeStore } from './store';
import { Notice, NOTICE_TARGET_LABELS, NOTICE_TARGETS, NoticeTarget } from './types';
import { X_MAX_WEIGHT } from '../lt/index';

/*
 * 予約した告知の管理画面（Web）。Discord のコマンドでは文面を書きにくく、一覧も見渡しにくいので、
 * ブラウザで一覧・入力・編集ができるようにする。
 *
 * 待ち受けと、誰が使えるかの確認は shared/admin-web.ts が受け持つ。
 */

const INDEX_HTML = path.join(__dirname, 'web-assets', 'index.html');
/** 画面に渡す形。サーバーのファイルのパスは出さず、日時は入力欄にそのまま入る形も付ける。 */
function toJson(notice: Notice) {
  const { imagePath, atByTarget: _atByTarget, ...rest } = notice;
  // 日時が未定の下書きは、入力欄を空にする
  const local = (at: string | null) => (at ? formatWhenInput(new Date(at)).replace(' ', 'T') : '');
  return {
    ...rest,
    hasImage: Boolean(imagePath && fs.existsSync(imagePath)),
    atLocal: local(notice.at),
    atLocalByTarget: Object.fromEntries(notice.targets.map(target => [target, local(atOf(notice, target))])),
    staggered: isStaggered(notice),
    atLabel: whenLabel(notice),
    retryTargets: retryTargets(notice),
  };
}

const text = (value: unknown) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '');

/** 画面から送られた文面と出し先を、レコードに入れる形にする（確かめるのは呼び出し側）。 */
function readContent(body: Record<string, unknown>) {
  const targets = NOTICE_TARGETS.filter(target => Array.isArray(body['targets']) && (body['targets'] as unknown[]).includes(target));
  const fields = {
    text: text(body['text']),
    xText: text(body['xText']) || null,
    vrchatText: text(body['vrchatText']) || null,
    vrchatTitle: text(body['vrchatTitle']) || null,
    targets: targets as NoticeTarget[],
    isProd: body['isProd'] === true,
    mention: body['mention'] !== false,
    vrchatNotify: body['vrchatNotify'] !== false,
  };
  return fields;
}

/** もう出した出し先。出したものは変えられないので、直すときもそのまま残す。 */
const postedTargets = (current: Notice | null) => (current ? current.targets.filter(target => current.results[target]?.ref) : []);

/** 画面から送られた文面と出し先に、もう出した出し先を残す（一部を出した後に直したとき）。 */
function readContentFor(body: Record<string, unknown>, current: Notice | null) {
  const fields = readContent(body);
  const posted = postedTargets(current);
  if (!current || posted.length === 0) return fields;
  const targets = NOTICE_TARGETS.filter(target => fields.targets.includes(target) || posted.includes(target));
  return { ...fields, targets, isProd: current.isProd };
}

/** 画面から送られた日時の文字列。atByTarget があれば出し先ごとの日時、無ければ全部の出し先に同じ日時を使う。 */
function whenTextOf(body: Record<string, unknown>, target: NoticeTarget): string {
  const byTarget = body['atByTarget'];
  const value = byTarget && typeof byTarget === 'object' ? (byTarget as Record<string, unknown>)[target] : body['at'];
  return text(value).replace('T', ' ');
}

/** 画面から送られた文面・出し先・日時を確かめて、レコードに入れる形にする。current は、直す前の告知（新しい告知なら null）。 */
function readFields(body: Record<string, unknown>, now: Date, current: Notice | null = null) {
  const fields = readContentFor(body, current);
  const posted = postedTargets(current);
  const times: Partial<Record<NoticeTarget, string>> = {};
  const results: Notice['results'] = {};
  const timeProblems = new Set<string>();
  const byTarget = Boolean(body['atByTarget']);
  for (const target of fields.targets) {
    const before = current?.results[target];
    if (current && posted.includes(target)) {
      times[target] = atOf(current, target)!;
      results[target] = before!;
      continue;
    }
    const at = parseWhen(whenTextOf(body, target), now);
    if (!at) {
      timeProblems.add(byTarget ? `${NOTICE_TARGET_LABELS[target]} の日時を読めませんでした。` : '日時を読めませんでした。');
      continue;
    }
    times[target] = at.toISOString();
    // 出せなかった出し先は、日時を変えなければ控えを残す（自動では出し直さない）。日時を変えたら、その日時にもう一度出す
    if (before && times[target] === atOf(current!, target)) results[target] = before;
    else if (at.getTime() <= now.getTime()) {
      timeProblems.add(byTarget ? `${NOTICE_TARGET_LABELS[target]} の ${formatWhen(at)} はもう過ぎています。` : `${formatWhen(at)} はもう過ぎています。`);
    }
  }
  const problems = [...timeProblems, ...contentProblems({ ...fields, targets: fields.targets.filter(target => !posted.includes(target)) })];
  if (problems.length === 0 && waitingTargets({ targets: fields.targets, results }).length === 0) {
    problems.push('これから出す出し先がありません。出せなかった出し先は、日時を変えるか、「出せなかった出し先を今すぐ出す」で出してください。');
  }
  if (problems.length > 0) throw new BadRequest(problems.join('\n'));
  return { ...fields, ...splitTimes(times), results };
}

/** 下書きに入れられる文面の長さ。書きかけを断らないよう、予約のときの上限より長くしておく。 */
const DRAFT_TEXT_MAX = 5000;

/**
 * 下書きとして残す内容。書きかけを残すためのものなので、日時や出し先が決まっていなくても、
 * X の上限を超えていても受け付ける（予約するときに確かめる）。
 */
function readDraft(body: Record<string, unknown>, now: Date, current: Notice | null = null) {
  if (postedTargets(current).length > 0) throw new BadRequest('もう出した出し先があるので、下書きには戻せません。残りを出さないときは、予約を取り消してください。');
  const fields = readContent(body);
  const bodies = [fields.text, fields.xText ?? '', fields.vrchatText ?? ''];
  if (bodies.every(value => value === '')) throw new BadRequest('下書きに残す文面がありません。');
  if (bodies.some(value => value.length > DRAFT_TEXT_MAX)) throw new BadRequest(`文面が長すぎます。${DRAFT_TEXT_MAX} 文字以下にしてください。`);
  const read = (whenText: string) => {
    const at = whenText ? parseWhen(whenText, now) : null;
    if (whenText && !at) throw new BadRequest('日時を読めませんでした。');
    return at?.toISOString();
  };
  // 出し先を決めていない下書きも、日時だけは残す
  const base = read(text(body['at']).replace('T', ' ')) ?? null;
  const times: Partial<Record<NoticeTarget, string>> = {};
  for (const target of fields.targets) {
    const at = read(whenTextOf(body, target));
    if (at) times[target] = at;
  }
  return { ...fields, ...(Object.keys(times).length > 0 ? splitTimes(times) : { at: base, atByTarget: {} }), results: {} };
}

/** data URL（data:image/png;base64,…）の画像を保存して、パスを返す。 */
function saveDataUrl(id: string, dataUrl: unknown): string {
  const match = typeof dataUrl === 'string' ? /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl) : null;
  if (!match) throw new BadRequest('画像を読めませんでした。');
  try {
    return noticeStore.saveImageData(id, Buffer.from(match[2]!, 'base64'), match[1]!);
  } catch (error) {
    if (error instanceof NoticeImageError) throw new BadRequest(error.message);
    throw error;
  }
}

/** 変えられる告知（予約中か下書き）を取り出す。 */
function editableOrThrow(id: string): Notice {
  const notice = noticeStore.get(id);
  if (!notice) throw new BadRequest('この告知は見つかりません。');
  if (notice.status !== 'scheduled' && notice.status !== 'draft') {
    throw new BadRequest('この告知は、もう予約中でも下書きでもないので変えられません。画面を読み直してください。');
  }
  return notice;
}

/** 予約した告知の画面（/）と API（/api/notices）。 */
export const noticeWebHandler: AdminWebHandler = async request => {
  if (request.method === 'GET' && request.parts.length === 0) {
    sendPage(request.res, INDEX_HTML);
    return true;
  }
  if (request.parts[0] !== 'api' || request.parts[1] !== 'notices') return false;
  await route(request);
  return true;
};

async function route({ client, req, res, method, parts, login }: AdminWebRequest): Promise<void> {
  const id = parts[2];
  const action = parts[3];

  if (method === 'GET' && !id) {
    sendJson(res, 200, {
      me: login,
      notices: noticeStore.list().map(toJson),
      limits: { xWeight: X_MAX_WEIGHT, text: NOTICE_TEXT_MAX, vrchatTitle: VRCHAT_TITLE_MAX, imageBytes: NOTICE_IMAGE_MAX_BYTES },
    });
    return;
  }
  if (method === 'GET' && id && action === 'image') {
    const image = noticeStore.get(id)?.imagePath;
    if (!image || !fs.existsSync(image)) {
      sendJson(res, 404, { error: '画像がありません。' });
      return;
    }
    const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[path.extname(image).slice(1)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(image));
    return;
  }

  // 入力中の内容を、テスト用の出し先に今すぐ出す。予約には触らない（まだ予約していない内容でも試せる）
  if (method === 'POST' && id === 'test' && !action) {
    const body = await readJson(req);
    const fields = readContent(body);
    const problems = contentProblems(fields);
    if (problems.length > 0) throw new BadRequest(problems.join('\n'));
    // image: 文字列なら選び直した画像、null なら画像なし、無ければ imageFrom の告知に付いている画像
    const temporary = typeof body['image'] === 'string' ? saveDataUrl(`test-${noticeStore.newId()}`, body['image']) : null;
    const saved = body['image'] === undefined && typeof body['imageFrom'] === 'string' ? noticeStore.get(body['imageFrom'])?.imagePath ?? null : null;
    try {
      sendJson(res, 200, { lines: await postNoticeTest(client, { ...fields, imagePath: temporary ?? saved }, fields.targets) });
    } finally {
      if (temporary) noticeStore.removeImage(temporary);
    }
    return;
  }

  // 入力中の内容を、予約せずに今すぐ出す（新しい告知は /publish、予約中の告知や下書きは /<ID>/publish）。
  // 出した告知は記録に残り、出せなかった出し先は後から「残りを今すぐ出す」で出し直せる
  if (method === 'POST' && ((id === 'publish' && !action) || (id && action === 'publish'))) {
    const body = await readJson(req);
    const existing = action === 'publish' ? editableOrThrow(id!) : null;
    const fields = readContentFor(body, existing);
    const posted = postedTargets(existing);
    const rest = fields.targets.filter(target => !posted.includes(target));
    const problems = contentProblems({ ...fields, targets: rest });
    if (problems.length > 0) throw new BadRequest(problems.join('\n'));
    const targetId = existing?.id ?? noticeStore.newId();
    // image: 文字列なら差し替え、null なら外す、無ければそのまま
    let imagePath = existing?.imagePath ?? null;
    if (typeof body['image'] === 'string') imagePath = saveDataUrl(targetId, body['image']);
    else if (body['image'] === null) imagePath = null;
    // 出した日時を記録に残す。書いてすぐ投稿を始めるので、見回りが先に出すことはない（同じ告知は同時に 1 回しか動かない）
    const now = new Date().toISOString();
    const times = splitTimes(Object.fromEntries(fields.targets.map(target => [target, posted.includes(target) ? atOf(existing!, target)! : now])));
    if (existing) {
      editableOrThrow(targetId);
      // もう出した出し先のほかは、控えを消して出し直す
      const results = Object.fromEntries(posted.map(target => [target, existing.results[target]!]));
      noticeStore.update(targetId, { ...fields, ...times, results, imagePath, status: 'scheduled' });
    } else {
      noticeStore.add(targetId, { ...fields, ...times, imagePath, createdBy: login, channelId: '' });
    }
    const result = await postNotice(client, targetId);
    if (!result) throw new BadRequest('この告知は、いま投稿しているところか、もう出し終わっています。');
    sendJson(res, 200, { notice: toJson(result.notice), lines: result.lines });
    return;
  }

  if (method === 'POST' && !id) {
    const body = await readJson(req);
    // draft: true なら、予約せずに下書きとして残す
    const draft = body['draft'] === true;
    const { results: _results, ...fields } = draft ? readDraft(body, new Date()) : readFields(body, new Date());
    const newId = noticeStore.newId();
    const imagePath = body['image'] ? saveDataUrl(newId, body['image']) : null;
    // 結果は運営チャンネルに知らせる（channelId が空なら runner が運営チャンネルに送る）
    const input = { ...fields, imagePath, createdBy: login, channelId: '' };
    sendJson(res, 200, { notice: toJson(noticeStore.add(newId, input, draft ? 'draft' : 'scheduled')) });
    return;
  }
  if (method === 'PUT' && id && !action) {
    const body = await readJson(req);
    const current = editableOrThrow(id);
    // draft: true なら下書きにする（予約中の告知は予約から外れる）。false なら予約する（下書きはここで予約になる）
    const draft = body['draft'] === true;
    const fields = draft ? readDraft(body, new Date(), current) : readFields(body, new Date(), current);
    // image: 文字列なら差し替え、null なら外す、無ければそのまま
    let imagePath = current.imagePath;
    if (typeof body['image'] === 'string') imagePath = saveDataUrl(id, body['image']);
    else if (body['image'] === null) imagePath = null;
    // 読んでから書くまでの間に見回りが出し始めていたら、変えない
    editableOrThrow(id);
    sendJson(res, 200, { notice: toJson(noticeStore.update(id, { ...fields, imagePath, status: draft ? 'draft' : 'scheduled' })) });
    return;
  }
  if (method === 'POST' && id && action === 'cancel') {
    const notice = noticeStore.get(id);
    if (!notice || !['draft', 'scheduled', 'failed', 'missed'].includes(notice.status)) throw new BadRequest('この告知は取り消せません。画面を読み直してください。');
    sendJson(res, 200, { notice: toJson(noticeStore.update(id, { status: 'cancelled' })) });
    return;
  }
  if (method === 'POST' && id && action === 'run') {
    const notice = noticeStore.get(id);
    const targets = notice ? retryTargets(notice) : [];
    if (targets.length === 0) throw new BadRequest('この告知は、いま出し直せる状態ではありません。画面を読み直してください。');
    const result = await postNotice(client, id, targets);
    if (!result) throw new BadRequest('この告知は、いま投稿しているところか、もう出し終わっています。');
    sendJson(res, 200, { notice: toJson(result.notice), lines: result.lines });
    return;
  }
  sendJson(res, 404, { error: '見つかりません。' });
}

/** 告知の画面だけを持つ管理画面のサーバー（テスト用。本番は入口が、全部の機能の画面をまとめて待ち受ける）。 */
export function createNoticeWebServer(client: Client): Server {
  return createAdminWebServer(client, [noticeWebHandler]);
}
