import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  pdfPageCount: vi.fn(),
  pdfToWebm: vi.fn(),
  config: {
    canvaMaxPdfMb: 50,
    slidesVideoSeconds: 1,
    slidesVideoHeight: 1080,
    pdfSlidesMaxPdfMb: 50,
    pdfSlidesMaxPages: 100,
    pdfSlidesTimeoutSeconds: 120,
  },
}));

vi.mock('../../../../video/pdf-to-webm', () => ({ pdfPageCount: mocks.pdfPageCount, pdfToWebm: mocks.pdfToWebm }));
vi.mock('../../../config', () => ({ config: mocks.config }));

import {
  checkPdfSource,
  convertPdfToSlides,
  enqueueConversion,
  MAX_QUEUED,
  pdfSlidesFileName,
  pdfSlidesMessage,
  PdfSlidesError,
} from '../pdf-slides';

const MEGABYTE = 1024 * 1024;
const PDF = Buffer.from('%PDF-1.7\n...');
const webmOf = (mb: number) => Buffer.alloc(Math.round(mb * MEGABYTE));

beforeEach(() => {
  mocks.pdfPageCount.mockReset().mockResolvedValue(12);
  mocks.pdfToWebm.mockReset().mockResolvedValue(webmOf(3));
  mocks.config.slidesVideoHeight = 1080;
});

describe('添付の確認', () => {
  it('PDF で、上限より小さければ通す（種類か拡張子のどちらかで見る）', () => {
    expect(() => checkPdfSource({ name: 'talk.pdf', size: 3 * MEGABYTE, contentType: 'application/pdf' })).not.toThrow();
    expect(() => checkPdfSource({ name: 'TALK.PDF', size: 3 * MEGABYTE, contentType: null })).not.toThrow();
  });

  it('PDF でないファイルは断る', () => {
    expect(() => checkPdfSource({ name: 'talk.pptx', size: 1, contentType: 'application/vnd.ms-powerpoint' })).toThrow(PdfSlidesError);
  });

  it('上限より大きい PDF は、大きさを添えて断る', () => {
    expect(() => checkPdfSource({ name: 'talk.pdf', size: 60 * MEGABYTE, contentType: 'application/pdf' }))
      .toThrow('PDF が 60.0MB あり、上限の 50MB を超えています。');
  });
});

describe('PDF をスライドの動画にする', () => {
  it('ページ数を数えてから、設定の高さ・頼まれた秒数・時間の上限で変換する', async () => {
    const slides = await convertPdfToSlides(PDF, 2);
    expect(mocks.pdfPageCount).toHaveBeenCalledWith(PDF, 120_000);
    expect(mocks.pdfToWebm).toHaveBeenCalledWith(PDF, { secondsPerPage: 2, height: 1080, timeoutMs: 120_000 });
    expect(slides).toMatchObject({ pages: 12, height: 1080 });
    expect(slides.sizeMb).toBeCloseTo(3, 1);
  });

  it('中身が PDF でなければ、変換に回さずに断る', async () => {
    await expect(convertPdfToSlides(Buffer.from('PK\u0003\u0004 zip'), 1)).rejects.toThrow('PDF として読めませんでした。');
    expect(mocks.pdfPageCount).not.toHaveBeenCalled();
  });

  it('ページが多すぎれば、変換せずに断る', async () => {
    mocks.pdfPageCount.mockResolvedValue(101);
    await expect(convertPdfToSlides(PDF, 1)).rejects.toThrow('PDF が 101 ページあり、上限の 100 ページを超えています。');
    expect(mocks.pdfToWebm).not.toHaveBeenCalled();
  });

  it('動画が添付の上限を超えたら、高さを 720px に下げてもう一度試す', async () => {
    mocks.pdfToWebm.mockResolvedValueOnce(webmOf(60)).mockResolvedValueOnce(webmOf(30));
    const slides = await convertPdfToSlides(PDF, 1);
    expect(mocks.pdfToWebm.mock.calls.map(call => (call[1] as { height: number }).height)).toEqual([1080, 720]);
    expect(slides.height).toBe(720);
  });

  it('下げても超えるときは、大きさを添えて断る', async () => {
    mocks.pdfToWebm.mockResolvedValue(webmOf(60));
    await expect(convertPdfToSlides(PDF, 1)).rejects.toThrow('動画が 60.0MB になり、添付の上限 50MB を超えました。');
    expect(mocks.pdfToWebm).toHaveBeenCalledTimes(2);
  });

  it('設定の高さがもう 720px 以下なら、下げて試し直さない', async () => {
    mocks.config.slidesVideoHeight = 720;
    mocks.pdfToWebm.mockResolvedValue(webmOf(60));
    await expect(convertPdfToSlides(PDF, 1)).rejects.toBeInstanceOf(PdfSlidesError);
    expect(mocks.pdfToWebm).toHaveBeenCalledTimes(1);
  });
});

describe('変換の順番待ち', () => {
  it('1 件ずつ、頼まれた順に進める。前の変換が失敗しても、次は進む', async () => {
    const order: string[] = [];
    let release!: () => void;
    const first = enqueueConversion(() => new Promise<void>(resolve => { release = () => { order.push('1 end'); resolve(); }; }));
    const failing = enqueueConversion(async () => { order.push('2 start'); throw new Error('boom'); });
    const third = enqueueConversion(async () => { order.push('3 start'); return 'ok'; });
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    await first;
    await expect(failing).rejects.toThrow('boom');
    expect(await third).toBe('ok');
    expect(order).toEqual(['1 end', '2 start', '3 start']);
  });

  it('変換中と順番待ちが上限まであれば、待たせずに断り、空けばまた受け付ける', async () => {
    let release!: () => void;
    const blocker = new Promise<void>(resolve => { release = resolve; });
    const jobs = Array.from({ length: MAX_QUEUED }, () => enqueueConversion(() => blocker));
    await expect(enqueueConversion(async () => 'x')).rejects.toThrow('いま変換が混んでいます');
    release();
    await Promise.all(jobs);
    expect(await enqueueConversion(async () => 'x')).toBe('x');
  });
});

describe('添付名とメッセージ', () => {
  it('添付名は、PDF の名前の拡張子を webm に変える', () => {
    expect(pdfSlidesFileName('talk.pdf')).toBe('talk.webm');
    expect(pdfSlidesFileName('Talk.v2.PDF')).toBe('Talk.v2.webm');
    expect(pdfSlidesFileName('.pdf')).toBe('slides.webm');
  });

  it('ページ数・大きさ・秒数と、VRChat での使い方を添える', () => {
    const message = pdfSlidesMessage({ webm: webmOf(3), pages: 12, sizeMb: 3.44, height: 1080 }, 'ta`lk.pdf', 2);
    expect(message).toContain('`talk.pdf` をスライドの動画にしました（12 ページ・3.4MB・1 ページ 2 秒）。');
    expect(message).toContain('VRChat の動画プレイヤー');
    expect(message).not.toContain('下げました');
  });

  it('高さを下げたときは、そのことを添える', () => {
    const message = pdfSlidesMessage({ webm: webmOf(3), pages: 12, sizeMb: 30, height: 720 }, 'talk.pdf', 1);
    expect(message).toContain('高さを 720px に下げました');
  });
});
