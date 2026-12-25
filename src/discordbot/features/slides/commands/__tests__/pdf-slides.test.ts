import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ChatInputCommandInteraction } from 'discord.js';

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

vi.mock('../../../../../video/pdf-to-webm', async () => ({
  ...await vi.importActual<typeof import('../../../../../video/pdf-to-webm')>('../../../../../video/pdf-to-webm'),
  pdfPageCount: mocks.pdfPageCount,
  pdfToWebm: mocks.pdfToWebm,
}));
vi.mock('../../../../config', () => ({ config: mocks.config }));

import { ConversionTimeoutError } from '../../../../../video/pdf-to-webm';
import { handlePdfSlidesCommand, pdfSlidesCommand } from '../pdf-slides';

const PDF = Buffer.from('%PDF-1.7\n...');
const fetchMock = vi.fn();

function interactionWith(file: { name: string; size: number; contentType: string | null; url: string }, seconds: number | null = null) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const deferReply = vi.fn().mockResolvedValue(undefined);
  const editReply = vi.fn().mockResolvedValue(undefined);
  const interaction = {
    options: { getAttachment: () => file, getInteger: () => seconds },
    reply, deferReply, editReply,
  } as unknown as ChatInputCommandInteraction;
  return { interaction, reply, deferReply, editReply };
}

const TALK = { name: 'talk.pdf', size: PDF.length, contentType: 'application/pdf', url: 'https://cdn.example/talk.pdf' };
const lastEdit = (editReply: ReturnType<typeof vi.fn>) => editReply.mock.calls[editReply.mock.calls.length - 1]![0] as unknown;

beforeEach(() => {
  mocks.pdfPageCount.mockReset().mockResolvedValue(12);
  mocks.pdfToWebm.mockReset().mockResolvedValue(Buffer.alloc(1024 * 1024));
  fetchMock.mockReset().mockResolvedValue({ ok: true, arrayBuffer: async () => PDF.buffer.slice(PDF.byteOffset, PDF.byteOffset + PDF.length) });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/pdf-slides', () => {
  it('PDF の添付（必須）と、1 ページあたりの秒数を受け取る', () => {
    const options = pdfSlidesCommand.toJSON().options ?? [];
    expect(options.map(option => [option.name, option.required ?? false])).toEqual([['file', true], ['seconds', false]]);
  });

  it('PDF をダウンロードして変換し、動画をチャンネルに見える形で返す', async () => {
    const { interaction, reply, deferReply, editReply } = interactionWith(TALK, 2);
    await handlePdfSlidesCommand(interaction);
    expect(reply).not.toHaveBeenCalled();
    // 引数なしの defer は、チャンネルに見える返信になる
    expect(deferReply).toHaveBeenCalledWith();
    expect(fetchMock).toHaveBeenCalledWith('https://cdn.example/talk.pdf');
    expect(mocks.pdfToWebm).toHaveBeenCalledWith(PDF, { secondsPerPage: 2, height: 1080, timeoutMs: 120_000 });
    const sent = lastEdit(editReply) as { content: string; files: { name: string }[]; allowedMentions: unknown };
    expect(sent.content).toContain('`talk.pdf` をスライドの動画にしました（12 ページ・1.0MB・1 ページ 2 秒）');
    expect(sent.files[0]!.name).toBe('talk.webm');
    expect(sent.allowedMentions).toEqual({ parse: [] });
  });

  it('秒数を省くと、司会進行スライドと同じ秒数にする', async () => {
    const { interaction } = interactionWith(TALK);
    await handlePdfSlidesCommand(interaction);
    expect(mocks.pdfToWebm).toHaveBeenCalledWith(PDF, expect.objectContaining({ secondsPerPage: 1 }));
  });

  it('PDF でない添付は、ダウンロードせずに本人にだけ断る', async () => {
    const { interaction, reply, deferReply } = interactionWith({ ...TALK, name: 'talk.png', contentType: 'image/png' });
    await handlePdfSlidesCommand(interaction);
    expect(reply).toHaveBeenCalledWith({ content: '❌ PDF ファイルを添付してください。', ephemeral: true });
    expect(deferReply).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ページが多すぎるなどの理由は、そのまま返す', async () => {
    mocks.pdfPageCount.mockResolvedValue(300);
    const { interaction, editReply } = interactionWith(TALK);
    await handlePdfSlidesCommand(interaction);
    expect(lastEdit(editReply)).toBe('❌ PDF が 300 ページあり、上限の 100 ページを超えています。');
  });

  it('時間がかかりすぎて止めたときは、そう伝える', async () => {
    mocks.pdfToWebm.mockRejectedValue(new ConversionTimeoutError('ffmpeg'));
    const { interaction, editReply } = interactionWith(TALK);
    await handlePdfSlidesCommand(interaction);
    expect(lastEdit(editReply)).toContain('変換に時間がかかりすぎたので、止めました');
  });

  it('変換の中のエラーは、中身をチャンネルに出さない', async () => {
    mocks.pdfToWebm.mockRejectedValue(new Error('Command failed: pdftoppm /tmp/pdf2webm-abc/input.pdf'));
    const { interaction, editReply } = interactionWith(TALK);
    await handlePdfSlidesCommand(interaction);
    expect(lastEdit(editReply)).toBe('❌ 変換できませんでした。PDF が壊れているか、パスワードが付いているかもしれません。');
  });
});
