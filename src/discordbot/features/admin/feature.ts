import type { BotFeature } from '../../interactions';
import { handleHelpCommand, helpCommand } from './commands/help';
import { checkPermissionsCommand, handleCheckPermissionsCommand } from './commands/check-permissions';
import { handleStatusCommand, statusCommand } from './commands/status';

/** 運営向けの確認のコマンド（Bot の設定と今週の状況・チャンネルの権限）と、コマンドの説明。 */
export const adminFeature: BotFeature = {
  commands: [
    { definition: statusCommand, handle: handleStatusCommand },
    { definition: checkPermissionsCommand, handle: handleCheckPermissionsCommand },
    { definition: helpCommand, handle: handleHelpCommand },
  ],
};
