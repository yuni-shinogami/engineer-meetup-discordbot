import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { buildCustomId } from '../../interactions';
import { isStaggered, retryTargets, vrchatTitleOf, whenLabel } from './notice';
import { Notice, NOTICE_STATUS_LABELS, NOTICE_TARGET_LABELS, NOTICE_TARGETS } from './types';

/*
 * 予約した告知の見せ方（運営チャンネルに出す内容の確認と、その下のボタン）。
 */

export const NOTICE_EDIT_BUTTON = 'notice:edit';
export const NOTICE_RETIME_BUTTON = 'notice:retime';
export const NOTICE_CANCEL_BUTTON = 'notice:cancel';
export const NOTICE_RUN_BUTTON = 'notice:run';

/** 確認に出す本文の長さ。長い本文は途中まで出す（メッセージの上限に収めるため）。 */
const PREVIEW_MAX = 600;

const quote = (text: string) => {
  const shown = text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX)}…（以下略）` : text;
  return shown.split('\n').map(line => `> ${line}`).join('\n');
};

function targetLine(notice: Notice): string {
  return NOTICE_TARGETS.filter(target => notice.targets.includes(target)).map(target => {
    const label = NOTICE_TARGET_LABELS[target];
    if (target === 'discord') return `${label}（お知らせのロールへのメンション${notice.mention ? 'あり' : 'なし'}）`;
    if (target === 'vrchat') return `${label}（メンバーへの通知${notice.vrchatNotify ? 'あり' : 'なし'}）`;
    return label;
  }).join('・');
}

/** 出し先ごとの結果。まだ何も出していなければ空。 */
function resultLines(notice: Notice): string[] {
  return NOTICE_TARGETS.flatMap(target => {
    const result = notice.results[target];
    if (!notice.targets.includes(target) || !result) return [];
    const label = NOTICE_TARGET_LABELS[target];
    return [result.ref ? `✅ ${label}: ${result.ref}` : `❌ ${label}: ${result.error ?? '失敗'}`];
  });
}

/** 一覧に出す 1 行（ID・日時・出し先・本文の頭）。 */
export function noticeLine(notice: Notice): string {
  const head = notice.text.split('\n')[0]!.slice(0, 30);
  const targets = NOTICE_TARGETS.filter(target => notice.targets.includes(target)).map(target => NOTICE_TARGET_LABELS[target]).join('・');
  return `・\`${notice.id}\` ${whenLabel(notice)}${notice.isProd ? '' : '（テスト）'}　${targets}　${NOTICE_STATUS_LABELS[notice.status]}　${head}`;
}

/** 予約した告知の内容の確認と、状態に合ったボタン。メッセージの返信・編集にそのまま渡せる。 */
export function noticeView(notice: Notice) {
  const lines = [
    `📣 **予約した告知** \`${notice.id}\`（${notice.isProd ? '🚀本番' : '🧪テスト'}）`,
    `状態: ${NOTICE_STATUS_LABELS[notice.status]}`,
    `日時: ${whenLabel(notice)}`,
    `出し先: ${targetLine(notice)}`,
    `画像: ${notice.imagePath ? 'あり（X と Discord に付けます）' : 'なし'}`,
    ...resultLines(notice),
    ...(notice.status === 'scheduled' && isStaggered(notice) ? ['出し先ごとの日時は、管理画面で変えます。'] : []),
    ...(notice.status === 'draft' ? ['下書きは、管理画面で続きを書いて予約します。'] : []),
    '',
    '**本文**',
    quote(notice.text),
  ];
  if (notice.targets.includes('x') && notice.xText) lines.push('**X 用の本文**', quote(notice.xText));
  if (notice.targets.includes('vrchat') && notice.vrchatText) lines.push('**VRChat グループ用の本文**', quote(notice.vrchatText));
  if (notice.targets.includes('vrchat')) lines.push(`**VRChat グループのタイトル**: ${vrchatTitleOf(notice)}`);

  const button = (key: string, label: string, style: ButtonStyle) =>
    new ButtonBuilder().setCustomId(buildCustomId(key, notice.id)).setLabel(label).setStyle(style);
  const buttons: ButtonBuilder[] = [];
  if (notice.status === 'scheduled') {
    if (retryTargets(notice).length > 0) buttons.push(button(NOTICE_RUN_BUTTON, '▶️ 出せなかった出し先を今すぐ出す', ButtonStyle.Primary));
    buttons.push(button(NOTICE_EDIT_BUTTON, '✏️ 文面を直す', ButtonStyle.Secondary));
    // 出し先ごとに分けた日時は、1 つの入力欄では直せないので、管理画面で変える
    if (!isStaggered(notice)) buttons.push(button(NOTICE_RETIME_BUTTON, '🕒 日時を変える', ButtonStyle.Secondary));
    buttons.push(button(NOTICE_CANCEL_BUTTON, '🗑️ 取り消す', ButtonStyle.Danger));
  } else if (notice.status === 'failed' || notice.status === 'missed') {
    buttons.push(
      button(NOTICE_RUN_BUTTON, '▶️ 残りを今すぐ出す', ButtonStyle.Primary),
      button(NOTICE_CANCEL_BUTTON, '🗑️ 取り消す', ButtonStyle.Danger),
    );
  }
  return {
    content: lines.join('\n'),
    components: buttons.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)] : [],
    // 本文に書かれたメンションは、確認では飛ばさない
    allowedMentions: { parse: [] },
  };
}
