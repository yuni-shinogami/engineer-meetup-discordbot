import { AttachmentBuilder } from 'discord.js';
import { config } from '../../config';
import { pdfPageCount, pdfToWebm } from '../../../video/pdf-to-webm';

/*
 * 参加者が投げた PDF を、VRChat の動画プレイヤーで流せるスライドの動画（webm）にする（/pdf-slides）。
 *
 * 司会進行スライド（slides.ts）と同じ変換を使うが、こちらは誰でも使えて、PDF の中身を選べない。
 * サーバーを使い切らないように、PDF の大きさ・ページ数・変換にかける時間を決めておき、変換は 1 件ずつ進める。
 */

const MEGABYTE = 1024 * 1024;

/** 動画が添付の上限を超えたときに、もう一度だけ試す高さ(px)。 */
const FALLBACK_HEIGHT = 720;

/** 変換中と順番待ちを合わせた件数の上限。これを超えたら、待たせずに断る。 */
export const MAX_QUEUED = 3;

/** 使った人にそのまま見せてよい理由（PDF が大きすぎる、混んでいる、など）。 */
export class PdfSlidesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfSlidesError';
  }
}

/** コマンドに添付されたファイルのうち、ここで見るもの。 */
export interface PdfSource {
  name: string;
  size: number;
  contentType: string | null;
}

/** ダウンロードする前に、添付が PDF で、大きすぎないことを確かめる。だめなら PdfSlidesError。 */
export function checkPdfSource(source: PdfSource): void {
  const looksLikePdf = source.contentType?.startsWith('application/pdf') || source.name.toLowerCase().endsWith('.pdf');
  if (!looksLikePdf) throw new PdfSlidesError('PDF ファイルを添付してください。');
  const sizeMb = source.size / MEGABYTE;
  if (sizeMb > config.pdfSlidesMaxPdfMb) {
    throw new PdfSlidesError(`PDF が ${sizeMb.toFixed(1)}MB あり、上限の ${config.pdfSlidesMaxPdfMb}MB を超えています。`);
  }
}

export interface PdfSlides {
  webm: Buffer;
  pages: number;
  sizeMb: number;
  /** 動画の高さ(px)。添付の上限に収めるために下げたときは、設定より小さい。 */
  height: number;
}

/**
 * PDF をスライドの動画にする。動画が添付の上限を超えたら、高さを下げてもう一度だけ試す。
 * PDF でない・ページが多すぎる・下げても収まらないときは PdfSlidesError。
 */
export async function convertPdfToSlides(pdf: Buffer, secondsPerPage: number): Promise<PdfSlides> {
  // PDF は先頭の近くに %PDF- がある。拡張子だけ .pdf にした別のファイルを、変換に回さない
  if (!pdf.subarray(0, 1024).includes('%PDF-')) throw new PdfSlidesError('PDF として読めませんでした。');
  const timeoutMs = config.pdfSlidesTimeoutSeconds * 1000;

  const pages = await pdfPageCount(pdf, timeoutMs);
  if (pages > config.pdfSlidesMaxPages) {
    throw new PdfSlidesError(`PDF が ${pages} ページあり、上限の ${config.pdfSlidesMaxPages} ページを超えています。`);
  }

  const heights = [config.slidesVideoHeight, FALLBACK_HEIGHT].filter((height, i, all) => i === 0 || height < all[0]!);
  let sizeMb = 0;
  for (const height of heights) {
    const webm = await pdfToWebm(pdf, { secondsPerPage, height, timeoutMs });
    sizeMb = webm.length / MEGABYTE;
    if (sizeMb <= config.canvaMaxPdfMb) return { webm, pages, sizeMb, height };
  }
  throw new PdfSlidesError(
    `動画が ${sizeMb.toFixed(1)}MB になり、添付の上限 ${config.canvaMaxPdfMb}MB を超えました。ページを減らして、もう一度試してください。`,
  );
}

let queued = 0;
let tail: Promise<unknown> = Promise.resolve();

/** 変換を 1 件ずつ、頼まれた順に進める。変換中と順番待ちが MAX_QUEUED 件あれば、待たせずに PdfSlidesError で断る。 */
export async function enqueueConversion<T>(job: () => Promise<T>): Promise<T> {
  if (queued >= MAX_QUEUED) {
    throw new PdfSlidesError('いま変換が混んでいます。少し待ってから、もう一度試してください。');
  }
  queued++;
  const result = tail.then(job).finally(() => { queued--; });
  tail = result.catch(() => undefined);
  return result;
}

/** 動画の添付名。元の PDF の名前の拡張子を webm に変える。 */
export function pdfSlidesFileName(pdfName: string): string {
  return `${pdfName.replace(/\.pdf$/i, '') || 'slides'}.webm`;
}

export function pdfSlidesAttachment(slides: PdfSlides, pdfName: string): AttachmentBuilder {
  return new AttachmentBuilder(slides.webm, { name: pdfSlidesFileName(pdfName) });
}

/** 動画に添えるメッセージ。VRChat での使い方を添える。 */
export function pdfSlidesMessage(slides: PdfSlides, pdfName: string, secondsPerPage: number): string {
  // 名前は使った人が決められるので、コードの囲みを壊す文字は落とす
  const name = pdfName.replace(/`/g, '');
  const lowered = slides.height < config.slidesVideoHeight ? `（添付の上限に収めるため、高さを ${slides.height}px に下げました）` : '';
  return [
    `📑 \`${name}\` をスライドの動画にしました（${slides.pages} ページ・${slides.sizeMb.toFixed(1)}MB・1 ページ ${secondsPerPage} 秒）${lowered}。`,
    'VRChat の動画プレイヤーに、この動画のリンク（動画を右クリック →「リンクをコピー」）を貼って再生し、シークでページを送れます。',
    'リンクは 1 日ほどで切れるので、使う直前にコピーし直してください。',
  ].join('\n');
}
