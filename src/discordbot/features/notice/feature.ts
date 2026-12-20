import type { BotFeature } from '../../interactions';
import {
  handleNoticeAddModal,
  handleNoticeCancelButton,
  handleNoticeCommand,
  handleNoticeEditButton,
  handleNoticeEditModal,
  handleNoticeRetimeButton,
  handleNoticeRetimeModal,
  handleNoticeRunButton,
  NOTICE_ADD_MODAL,
  NOTICE_EDIT_MODAL,
  NOTICE_RETIME_MODAL,
  noticeCommand,
} from './commands/notice';
import { startNoticeRunner } from './runner';
import { startNoticeWeb } from './web';
import { NOTICE_CANCEL_BUTTON, NOTICE_EDIT_BUTTON, NOTICE_RETIME_BUTTON, NOTICE_RUN_BUTTON } from './view';

/**
 * 予約した告知（いつもの告知とは別に、決めた日時に 1 回だけ出す告知）。
 * 管理画面（Web。web.ts）か /notice で予約し、直す・取り消す。時刻になったら自動で出す。
 */
export const noticeFeature: BotFeature = {
  commands: [
    { definition: noticeCommand, handle: handleNoticeCommand },
  ],
  buttons: {
    [NOTICE_EDIT_BUTTON]: handleNoticeEditButton,
    [NOTICE_RETIME_BUTTON]: handleNoticeRetimeButton,
    [NOTICE_CANCEL_BUTTON]: handleNoticeCancelButton,
    [NOTICE_RUN_BUTTON]: handleNoticeRunButton,
  },
  modals: {
    [NOTICE_ADD_MODAL]: handleNoticeAddModal,
    [NOTICE_EDIT_MODAL]: handleNoticeEditModal,
    [NOTICE_RETIME_MODAL]: handleNoticeRetimeModal,
  },
  // 時刻になった告知を出す見回りと、管理画面（設定しているときだけ）を始める
  onReady: async client => {
    await startNoticeRunner(client);
    startNoticeWeb(client);
  },
};
