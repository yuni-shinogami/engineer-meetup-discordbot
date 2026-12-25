import { SlashCommandBuilder, ChatInputCommandInteraction } from 'discord.js';
import { config } from '../../../config';
import { ConversionTimeoutError } from '../../../../video/pdf-to-webm';
import {
  checkPdfSource,
  convertPdfToSlides,
  enqueueConversion,
  pdfSlidesAttachment,
  pdfSlidesMessage,
  PdfSlidesError,
} from '../pdf-slides';

const MAX_SECONDS = 10;

export const pdfSlidesCommand = new SlashCommandBuilder()
  .setName('pdf-slides')
  .setDescription('PDF を、VRChat の動画プレイヤーで流せるスライドの動画（webm）に変換します')
  .addAttachmentOption(option =>
    option.setName('file')
      .setDescription('変換する PDF')
      .setRequired(true),
  )
  .addIntegerOption(option =>
    option.setName('seconds')
      .setDescription('1 ページあたりの秒数（既定: 1）')
      .setMinValue(1)
      .setMaxValue(MAX_SECONDS),
  );

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`PDF をダウンロードできませんでした (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

/** 使った人に見せる理由。中の仕組みのエラー（コマンドの出力など）は、チャンネルに出さない。 */
function reasonOf(error: unknown): string {
  if (error instanceof PdfSlidesError) return error.message;
  if (error instanceof ConversionTimeoutError) return '変換に時間がかかりすぎたので、止めました。ページを減らして、もう一度試してください。';
  return '変換できませんでした。PDF が壊れているか、パスワードが付いているかもしれません。';
}

/** 誰でも使える。運営ロールは見ない。 */
export async function handlePdfSlidesCommand(interaction: ChatInputCommandInteraction) {
  const file = interaction.options.getAttachment('file', true);
  const seconds = interaction.options.getInteger('seconds') ?? config.slidesVideoSeconds;

  try {
    checkPdfSource(file);
  } catch (error) {
    await interaction.reply({ content: `❌ ${reasonOf(error)}`, ephemeral: true });
    return;
  }

  // ダウンロードと動画化で数十秒かかる。3 秒の応答期限に間に合わないので defer する。
  await interaction.deferReply();
  try {
    await interaction.editReply('PDF をスライドの動画に変換しています...');
    const slides = await enqueueConversion(async () => convertPdfToSlides(await download(file.url), seconds));
    await interaction.editReply({
      content: pdfSlidesMessage(slides, file.name, seconds),
      files: [pdfSlidesAttachment(slides, file.name)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (!(error instanceof PdfSlidesError)) console.error('handlePdfSlidesCommand failed:', error);
    await interaction.editReply(`❌ ${reasonOf(error)}`).catch(() => undefined);
  }
}
