import type { BotFeature } from '../../interactions';
import { handlePdfSlidesCommand, pdfSlidesCommand } from './commands/pdf-slides';
import { handleSlidesCommand, slidesCommand } from './commands/slides';

/**
 * 司会進行スライドを Canva から取って投稿するコマンドと、参加者が投げた PDF をスライドの動画にするコマンド。
 * 開催確認の YES からの自動投稿は、index.ts の postSlidesToChannel を呼ぶ。
 */
export const slidesFeature: BotFeature = {
  commands: [
    { definition: slidesCommand, handle: handleSlidesCommand },
    { definition: pdfSlidesCommand, handle: handlePdfSlidesCommand },
  ],
};
