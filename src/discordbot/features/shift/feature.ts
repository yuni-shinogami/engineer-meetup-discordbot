import type { BotFeature } from '../../interactions';
import { handleShiftCommand, handleShiftToggleButton, shiftCommand } from './commands/shift';
import { SHIFT_TOGGLE_BUTTON } from './shift';
import { shiftWebHandler } from './web';

/**
 * スタッフのシフト（その開催日の主催の担当）。
 * 主催が管理画面（web.ts）で期間を決めて希望を募集し、スタッフはシフト表のボタンで希望を出す。主催が管理画面で担当を承認する。
 */
export const shiftFeature: BotFeature = {
  commands: [
    { definition: shiftCommand, handle: handleShiftCommand },
  ],
  buttons: {
    [SHIFT_TOGGLE_BUTTON]: handleShiftToggleButton,
  },
  web: shiftWebHandler,
};
