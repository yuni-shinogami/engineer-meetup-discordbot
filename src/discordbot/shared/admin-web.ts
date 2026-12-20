import fs from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { Client } from 'discord.js';
import { config } from '../config';

/*
 * 運営の管理画面（Web）の土台。Discord のコマンドでは文面を書いたり一覧を見渡したりしにくい操作を、ブラウザでできるようにする。
 * 画面と API は各機能が持ち（BotFeature の web）、ここは待ち受け・誰が使えるかの確認・共通の返し方だけを受け持つ。
 *
 * Bot の中で 127.0.0.1 だけに待ち受け、外へは `tailscale serve` が tailnet の中だけに出す。
 * tailscale serve が付ける Tailscale-User-Login（アクセスした人の tailnet のログイン名）が、
 * ADMIN_WEB_ALLOWED_LOGINS に入っているときだけ受け付ける。
 */

/** 画像（5MB）を data URL で受け取るので、その分の余裕を持たせる。 */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** そのまま画面に見せてよい、入力の誤り。 */
export class BadRequest extends Error {}

/** 機能の画面や API に渡す、1 回分のアクセス。 */
export interface AdminWebRequest {
  req: IncomingMessage;
  res: ServerResponse;
  client: Client;
  method: string;
  url: URL;
  /** パスを / で分けたもの（/api/notices/abc → ['api', 'notices', 'abc']） */
  parts: string[];
  /** アクセスした人の tailnet のログイン名（許可した人であることは確かめてある） */
  login: string;
}

/** 機能が持つ画面と API。自分の受け持つパスなら応えて true、違えば何もせず false を返す。 */
export type AdminWebHandler = (request: AdminWebRequest) => Promise<boolean>;

function allowedLogins(): string[] {
  return config.adminWebAllowedLogins.split(',').map(login => login.trim().toLowerCase()).filter(Boolean);
}

/** アクセスした人の tailnet のログイン名。許可した人でなければ null。 */
function loginOf(req: IncomingMessage): string | null {
  const header = req.headers['tailscale-user-login'];
  const login = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase();
  return login && allowedLogins().includes(login) ? login : null;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** 画面の HTML を返す。 */
export function sendPage(res: ServerResponse, filePath: string): void {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(filePath));
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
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

async function route(client: Client, handlers: readonly AdminWebHandler[], req: IncomingMessage, res: ServerResponse, login: string): Promise<void> {
  const method = req.method ?? 'GET';
  // 書き換えは、ほかのサイトのページから送らせないよう、画面の JavaScript だけが付けられるヘッダーを求める
  if (method !== 'GET' && req.headers['x-admin-web'] !== '1' && req.headers['x-notice-web'] !== '1') {
    sendJson(res, 403, { error: 'この画面からの操作だけを受け付けます。' });
    return;
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  const request: AdminWebRequest = { req, res, client, method, url, parts: url.pathname.split('/').filter(Boolean), login };
  for (const handler of handlers) {
    if (await handler(request)) return;
  }
  sendJson(res, 404, { error: '見つかりません。' });
}

/** 管理画面のサーバー。テストから使えるよう、待ち受けは呼び出し側がする。 */
export function createAdminWebServer(client: Client, handlers: readonly AdminWebHandler[]): Server {
  return createServer((req, res) => {
    const login = loginOf(req);
    if (!login) {
      sendJson(res, 403, { error: 'この画面を使う許可がありません。' });
      return;
    }
    route(client, handlers, req, res, login).catch(error => {
      if (error instanceof BadRequest) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      console.error('管理画面でエラーが起きました:', error);
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });
}

/** ADMIN_WEB_PORT と ADMIN_WEB_ALLOWED_LOGINS がそろっているときだけ、管理画面を 127.0.0.1 で待ち受ける。 */
export function startAdminWeb(client: Client, handlers: readonly AdminWebHandler[]): void {
  if (!config.adminWebPort || handlers.length === 0) return;
  if (allowedLogins().length === 0) {
    console.warn('ADMIN_WEB_ALLOWED_LOGINS が空なので、管理画面は起動しません。');
    return;
  }
  const server = createAdminWebServer(client, handlers);
  server.on('error', error => console.error('管理画面を起動できませんでした:', error));
  server.listen(config.adminWebPort, '127.0.0.1', () => {
    console.log(`Admin web is active on 127.0.0.1:${config.adminWebPort}.`);
  });
}
