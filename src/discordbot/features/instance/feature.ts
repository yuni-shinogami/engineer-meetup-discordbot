import { config } from '../../config';
import type { BotFeature } from '../../interactions';
import { createInstanceCommand, handleCreateInstanceCommand } from './commands/create-instance';
import { handleVrcLinkCommand, vrcLinkCommand } from './commands/vrc-link';
import {
  handleLtRecordEndButton,
  handleLtRecordMarkButton,
  handleLtRecordStartButton,
  handleLtRecordStatusButton,
  handleLtRecordStopButton,
  handleLtRecordStopConfirm,
  handleJoinSubAndArrangeButton,
  handlePedestalButton,
  handleRadioPrepButton,
  handleStandbyButton,
  LT_REC_END_BUTTON,
  LT_REC_MARK_BUTTON,
  LT_REC_PEDESTAL_BUTTON,
  LT_REC_RADIO_BUTTON,
  LT_REC_STANDBY_BUTTON,
  LT_REC_START_BUTTON,
  LT_REC_STATUS_BUTTON,
  LT_REC_STOP_BUTTON,
  LT_REC_STOP_CONFIRM,
} from './lt-recorder';
import {
  handleLiveEndButton,
  handleLiveEndConfirm,
  handleLiveStartButton,
  handleLiveStartModal,
  handleLiveAngleButton,
  handleLiveViewButton,
  LIVE_ANGLE_BUTTON,
  LIVE_END_BUTTON,
  LIVE_END_CONFIRM,
  LIVE_START_BUTTON,
  LIVE_START_MODAL,
  LIVE_VIEW_BUTTON,
} from './live';
import { startQueueRecorder } from './queue-recorder';
import { handleInviteMeButton, VRC_INVITE_ME_BUTTON } from './vrc-invite';
import { VRC_JOIN_SUB_BUTTON } from './vrc-launcher';

/**
 * VRChat のインスタンス作成・招待・アカウント登録と、/create-instance の結果に付くボタン
 * （サブアカウントで入る・自分に招待・LT 録画・ラジオ準備・待機場所・ペデスタル・YouTube ライブ）。
 * 「サブアカウントで入る」は、入室を確かめたら続けてペデスタルを出し、待機場所へ移す。
 */
export const instanceFeature: BotFeature = {
  commands: [
    { definition: createInstanceCommand, handle: handleCreateInstanceCommand },
    { definition: vrcLinkCommand, handle: handleVrcLinkCommand },
  ],
  buttons: {
    [VRC_JOIN_SUB_BUTTON]: handleJoinSubAndArrangeButton,
    [VRC_INVITE_ME_BUTTON]: handleInviteMeButton,
    [LT_REC_START_BUTTON]: handleLtRecordStartButton,
    [LT_REC_RADIO_BUTTON]: handleRadioPrepButton,
    [LT_REC_STANDBY_BUTTON]: handleStandbyButton,
    [LT_REC_PEDESTAL_BUTTON]: handlePedestalButton,
    [LT_REC_MARK_BUTTON]: handleLtRecordMarkButton,
    [LT_REC_END_BUTTON]: handleLtRecordEndButton,
    [LT_REC_STATUS_BUTTON]: handleLtRecordStatusButton,
    [LT_REC_STOP_BUTTON]: handleLtRecordStopButton,
    [LT_REC_STOP_CONFIRM]: handleLtRecordStopConfirm,
    [LIVE_START_BUTTON]: handleLiveStartButton,
    [LIVE_END_BUTTON]: handleLiveEndButton,
    [LIVE_END_CONFIRM]: handleLiveEndConfirm,
    [LIVE_VIEW_BUTTON]: handleLiveViewButton,
    [LIVE_ANGLE_BUTTON]: handleLiveAngleButton,
  },
  modals: {
    [LIVE_START_MODAL]: handleLiveStartModal,
  },
  // 本番のインスタンスの待機列と人数を 1 分おきに記録する（engineer-meetup-analytics が取り込む）
  onReady: async () => {
    if (config.vrcStateDir) startQueueRecorder();
  },
};
