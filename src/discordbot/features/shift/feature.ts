import type { BotFeature } from '../../interactions';
import { handleShiftCommand, handleShiftToggleButton, shiftCommand } from './commands/shift';
import { SHIFT_TOGGLE_BUTTON } from './shift';

/** スタッフのシフト（その開催日の主催の担当）の登録（/shift とシフト表のボタン）。 */
export const shiftFeature: BotFeature = {
  commands: [
    { definition: shiftCommand, handle: handleShiftCommand },
  ],
  buttons: {
    [SHIFT_TOGGLE_BUTTON]: handleShiftToggleButton,
  },
};
