import fs from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import path from 'path';
import { Client } from 'discord.js';
import { config } from '../../config';
import { contentProblems, formatWhen, formatWhenInput, NOTICE_TEXT_MAX, parseWhen, VRCHAT_TITLE_MAX, whenLabel } from './notice';
import { postNotice, postNoticeTest } from './post';
import { NOTICE_IMAGE_MAX_BYTES, NoticeImageError, noticeStore } from './store';
import { Notice, NOTICE_TARGETS, NoticeTarget } from './types';
import { X_MAX_WEIGHT } from '../lt/index';

/*
 * 予約した告知の管理画面（Web）。Discord のコマンドでは文面を書きにくく、一覧も見渡しにくいので、
 * ブラウザで一覧・入力・編集ができるようにする。
 *
 * Bot の中で 127.0.0.1 だけに待ち受け、外へは `tailscale serve` が tailnet の中だけに出す。
 * tailscale serve が付ける Tailscale-User-Login（アクセスした人の tailnet のログイン名）が、
 * NOTICE_WEB_ALLOWED_LOGINS に入っているときだけ受け付ける。
 */

const INDEX_HTML = path.join(__dirname, 'web-assets', 'index.html');
/** 画像（5MB）を data URL で受け取るので、その分の余裕を持たせる。 */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** そのまま画面に見せてよい、入力の誤り。 */
class BadRequest extends Error {}

function allowedLogins(): string[] {
  return config.noticeWebAllowedLogins.split(',').map(login => login.trim().toLowerCase()).filter(Boolean);
}

/** アクセスした人の tailnet のログイン名。許可した人でなければ null。 */
function loginOf(req: IncomingMessage): string | null {
  const header = req.headers['tailscale-user-login'];
  const login = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase();
  return login && allowedLogins().includes(login) ? login : null;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BadRequest('送った内容が大きすぎます。画像は 5MB 以下にしてください。');
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // 下で断る
  }
  throw new BadRequest('送った内容を読めませんでした。');
}

/** 画面に渡す形。サーバーのファイルのパスは出さず、日時は入力欄にそのまま入る形も付ける。 */
function toJson(notice: Notice) {
  const { imagePath, ...rest } = notice;
  return {
    ...rest,
    hasImage: Boolean(imagePath && fs.existsSync(imagePath)),
    // 日時が未定の下書きは、入力欄を空にする
    atLocal: notice.at ? formatWhenInput(new Date(notice.at)).replace(' ', 'T') : '',
    atLabel: whenLabel(notice.at),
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

/** 画面から送られた文面・出し先・日時を確かめて、レコードに入れる形にする。 */
function readFields(body: Record<string, unknown>, now: Date) {
  const fields = readContent(body);
  const at = parseWhen(text(body['at']).replace('T', ' '), now);
  const problems = contentProblems(fields);
  if (!at) problems.unshift('日時を読めませんでした。');
  else if (at.getTime() <= now.getTime()) problems.unshift(`${formatWhen(at)} はもう過ぎています。`);
  if (problems.length > 0) throw new BadRequest(problems.join('\n'));
  return { ...fields, at: at!.toISOString() };
}

/** 下書きに入れられる文面の長さ。書きかけを断らないよう、予約のときの上限より長くしておく。 */
const DRAFT_TEXT_MAX = 5000;

/**
 * 下書きとして残す内容。書きかけを残すためのものなので、日時や出し先が決まっていなくても、
 * X の上限を超えていても受け付ける（予約するときに確かめる）。
 */
function readDraft(body: Record<string, unknown>, now: Date) {
  const fields = readContent(body);
  const bodies = [fields.text, fields.xText ?? '', fields.vrchatText ?? ''];
  if (bodies.every(value => value === '')) throw new BadRequest('下書きに残す文面がありません。');
  if (bodies.some(value => value.length > DRAFT_TEXT_MAX)) throw new BadRequest(`文面が長すぎます。${DRAFT_TEXT_MAX} 文字以下にしてください。`);
  const whenText = text(body['at']);
  const at = whenText ? parseWhen(whenText.replace('T', ' '), now) : null;
  if (whenText && !at) throw new BadRequest('日時を読めませんでした。');
  return { ...fields, at: at ? at.toISOString() : null };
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

async function route(client: Client, req: IncomingMessage, res: ServerResponse, login: string): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  const method = req.method ?? 'GET';

  if (method === 'GET' && parts.length === 0) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(INDEX_HTML));
    return;
  }
  if (parts[0] !== 'api' || parts[1] !== 'notices') {
    send(res, 404, { error: '見つかりません。' });
    return;
  }
  const id = parts[2];
  const action = parts[3];

  if (method === 'GET' && !id) {
    send(res, 200, {
      me: login,
      notices: noticeStore.list().map(toJson),
      limits: { xWeight: X_MAX_WEIGHT, text: NOTICE_TEXT_MAX, vrchatTitle: VRCHAT_TITLE_MAX, imageBytes: NOTICE_IMAGE_MAX_BYTES },
    });
    return;
  }
  if (method === 'GET' && id && action === 'image') {
    const image = noticeStore.get(id)?.imagePath;
    if (!image || !fs.existsSync(image)) {
      send(res, 404, { error: '画像がありません。' });
      return;
    }
    const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[path.extname(image).slice(1)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(image));
    return;
  }

  // ここから下は書き換え。ほかのサイトのページから送らせないよう、画面の JavaScript だけが付けられるヘッダーを求める
  if (req.headers['x-notice-web'] !== '1') {
    send(res, 403, { error: 'この画面からの操作だけを受け付けます。' });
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
      send(res, 200, { lines: await postNoticeTest(client, { ...fields, imagePath: temporary ?? saved }, fields.targets) });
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
    const fields = readContent(body);
    const problems = contentProblems(fields);
    if (problems.length > 0) throw new BadRequest(problems.join('\n'));
    const targetId = existing?.id ?? noticeStore.newId();
    // image: 文字列なら差し替え、null なら外す、無ければそのまま
    let imagePath = existing?.imagePath ?? null;
    if (typeof body['image'] === 'string') imagePath = saveDataUrl(targetId, body['image']);
    else if (body['image'] === null) imagePath = null;
    // 出した日時を記録に残す。書いてすぐ投稿を始めるので、見回りが先に出すことはない（同じ告知は同時に 1 回しか動かない）
    const at = new Date().toISOString();
    if (existing) {
      editableOrThrow(targetId);
      noticeStore.update(targetId, { ...fields, imagePath, at, status: 'scheduled' });
    } else {
      noticeStore.add(targetId, { ...fields, imagePath, at, createdBy: login, channelId: '' });
    }
    const result = await postNotice(client, targetId);
    if (!result) throw new BadRequest('この告知は、いま投稿しているところか、もう出し終わっています。');
    send(res, 200, { notice: toJson(result.notice), lines: result.lines });
    return;
  }

  if (method === 'POST' && !id) {
    const body = await readJson(req);
    // draft: true なら、予約せずに下書きとして残す
    const draft = body['draft'] === true;
    const fields = draft ? readDraft(body, new Date()) : readFields(body, new Date());
    const newId = noticeStore.newId();
    const imagePath = body['image'] ? saveDataUrl(newId, body['image']) : null;
    // 結果は運営チャンネルに知らせる（channelId が空なら runner が運営チャンネルに送る）
    const input = { ...fields, imagePath, createdBy: login, channelId: '' };
    send(res, 200, { notice: toJson(noticeStore.add(newId, input, draft ? 'draft' : 'scheduled')) });
    return;
  }
  if (method === 'PUT' && id && !action) {
    const body = await readJson(req);
    const current = editableOrThrow(id);
    // draft: true なら下書きにする（予約中の告知は予約から外れる）。false なら予約する（下書きはここで予約になる）
    const draft = body['draft'] === true;
    const fields = draft ? readDraft(body, new Date()) : readFields(body, new Date());
    // image: 文字列なら差し替え、null なら外す、無ければそのまま
    let imagePath = current.imagePath;
    if (typeof body['image'] === 'string') imagePath = saveDataUrl(id, body['image']);
    else if (body['image'] === null) imagePath = null;
    // 読んでから書くまでの間に見回りが出し始めていたら、変えない
    editableOrThrow(id);
    send(res, 200, { notice: toJson(noticeStore.update(id, { ...fields, imagePath, status: draft ? 'draft' : 'scheduled' })) });
    return;
  }
  if (method === 'POST' && id && action === 'cancel') {
    const notice = noticeStore.get(id);
    if (!notice || !['draft', 'scheduled', 'failed', 'missed'].includes(notice.status)) throw new BadRequest('この告知は取り消せません。画面を読み直してください。');
    send(res, 200, { notice: toJson(noticeStore.update(id, { status: 'cancelled' })) });
    return;
  }
  if (method === 'POST' && id && action === 'run') {
    const notice = noticeStore.get(id);
    if (!notice || !['failed', 'missed'].includes(notice.status)) throw new BadRequest('この告知は、いま出し直せる状態ではありません。画面を読み直してください。');
    const result = await postNotice(client, id);
    if (!result) throw new BadRequest('この告知は、いま投稿しているところか、もう出し終わっています。');
    send(res, 200, { notice: toJson(result.notice), lines: result.lines });
    return;
  }
  send(res, 404, { error: '見つかりません。' });
}

/** 管理画面のサーバー。テストから使えるよう、待ち受けは呼び出し側がする。 */
export function createNoticeWebServer(client: Client): Server {
  return createServer((req, res) => {
    const login = loginOf(req);
    if (!login) {
      send(res, 403, { error: 'この画面を使う許可がありません。' });
      return;
    }
    route(client, req, res, login).catch(error => {
      if (error instanceof BadRequest) {
        send(res, 400, { error: error.message });
        return;
      }
      console.error('予約した告知の管理画面でエラーが起きました:', error);
      send(res, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });
}

/** NOTICE_WEB_PORT と NOTICE_WEB_ALLOWED_LOGINS がそろっているときだけ、管理画面を 127.0.0.1 で待ち受ける。 */
export function startNoticeWeb(client: Client): void {
  if (!config.noticeWebPort) return;
  if (allowedLogins().length === 0) {
    console.warn('NOTICE_WEB_ALLOWED_LOGINS が空なので、予約した告知の管理画面は起動しません。');
    return;
  }
  const server = createNoticeWebServer(client);
  server.on('error', error => console.error('予約した告知の管理画面を起動できませんでした:', error));
  server.listen(config.noticeWebPort, '127.0.0.1', () => {
    console.log(`Notice web is active on 127.0.0.1:${config.noticeWebPort}.`);
  });
}
