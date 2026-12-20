import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from '../../config';
import { Notice, NoticeInput } from './types';

interface NoticeStoreData {
  notices: Notice[];
}

/** 受け付ける画像形式。X に添付できる形式に合わせている。 */
const EXTENSION_BY_MIME = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

/** X に添付できる画像の上限（5MB）に合わせる。 */
export const NOTICE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** 画像の受け取りに失敗した理由のうち、そのまま利用者に見せてよいもの。 */
export class NoticeImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoticeImageError';
  }
}

/** 添付の Content-Type から拡張子を決める。受け付けない形式なら null。 */
export function noticeImageExtension(contentType: string | null | undefined): string | null {
  const mime = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  return EXTENSION_BY_MIME.get(mime) ?? null;
}

/**
 * 予約した告知の永続化。週次状態（storage.ts）とは寿命が違うのでファイルを分けている。
 * 定期実行と interaction から同時に読み書きされうるため、tmp への書き出し → rename で原子的に差し替える。
 */
export class NoticeStore {
  private data: NoticeStoreData;

  constructor(
    private readonly storePath: string = config.noticeStorePath,
    private readonly imagesDir: string = config.noticeImagesDir,
  ) {
    this.data = this.load();
  }

  private load(): NoticeStoreData {
    if (!fs.existsSync(this.storePath)) return { notices: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf-8')) as Partial<NoticeStoreData>;
      const notices = Array.isArray(parsed.notices) ? parsed.notices : [];
      // VRChat グループ用の本文を足す前に予約したレコードには、その項目が無い
      return { notices: notices.map(notice => ({ ...notice, vrchatText: notice.vrchatText ?? null })) };
    } catch (e) {
      console.error('Failed to load notice store:', e);
      return { notices: [] };
    }
  }

  private save(): void {
    const dir = path.dirname(this.storePath);
    if (dir && dir !== '.' && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.storePath);
  }

  /** 出す日時の早い順（日時が未定の下書きは先頭）。 */
  list(): Notice[] {
    return [...this.data.notices].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  }

  get(id: string): Notice | undefined {
    return this.data.notices.find(notice => notice.id === id);
  }

  /** まだ使っていない ID（6 桁の 16 進）。ボタンの customId とコマンドの引数に使う。 */
  newId(): string {
    for (;;) {
      const id = randomBytes(3).toString('hex');
      if (!this.get(id)) return id;
    }
  }

  /** 予約する。status に 'draft' を渡すと、予約せずに下書きとして残す。 */
  add(id: string, input: NoticeInput, status: 'scheduled' | 'draft' = 'scheduled', now: Date = new Date()): Notice {
    const notice: Notice = { ...input, id, createdAt: now.toISOString(), status, results: {} };
    this.data.notices.push(notice);
    this.save();
    return notice;
  }

  update(id: string, patch: Partial<Omit<Notice, 'id'>>): Notice {
    const index = this.data.notices.findIndex(notice => notice.id === id);
    if (index < 0) throw new Error(`予約した告知が見つかりません: ${id}`);
    const updated = { ...this.data.notices[index]!, ...patch };
    this.data.notices[index] = updated;
    this.save();
    return updated;
  }

  /**
   * 添付の画像を取ってきて保存し、そのパスを返す。
   * Discord の添付 URL は署名付きで失効するため、URL を控えるのではなく、その場で実体を保存する。
   */
  async saveImage(id: string, url: string): Promise<string> {
    let response: Response;
    try {
      response = await fetch(url);
    } catch (error) {
      throw new NoticeImageError(`画像を取得できませんでした: ${error instanceof Error ? error.message : error}`);
    }
    if (!response.ok) throw new NoticeImageError(`画像を取得できませんでした (HTTP ${response.status})`);

    return this.saveImageData(id, Buffer.from(await response.arrayBuffer()), response.headers.get('content-type'));
  }

  /** 画像の中身を確かめて保存し、そのパスを返す。同じ告知の前の画像（拡張子が違うもの）は消す。 */
  saveImageData(id: string, buffer: Buffer, contentType: string | null): string {
    const extension = noticeImageExtension(contentType);
    if (!extension) {
      throw new NoticeImageError('対応していない画像形式です。PNG / JPEG / WebP / GIF のいずれかでお願いします。');
    }
    if (buffer.byteLength > NOTICE_IMAGE_MAX_BYTES) {
      const mb = (buffer.byteLength / 1024 / 1024).toFixed(1);
      throw new NoticeImageError(`画像が大きすぎます（${mb}MB）。X に添付できる 5MB 以下にしてください。`);
    }

    fs.mkdirSync(this.imagesDir, { recursive: true });
    for (const existing of fs.readdirSync(this.imagesDir)) {
      if (existing.startsWith(`${id}.`)) fs.unlinkSync(path.join(this.imagesDir, existing));
    }
    const filePath = path.join(this.imagesDir, `${id}.${extension}`);
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, filePath);
    return filePath;
  }

  /** 保存した画像を消す（テストで出すために一時的に置いた画像の片付け）。無ければ何もしない。 */
  removeImage(filePath: string): void {
    fs.rmSync(filePath, { force: true });
  }
}

/** プロセス全体で共有する、予約した告知のストア。 */
export const noticeStore = new NoticeStore();
