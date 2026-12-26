import { SlashCommandBuilder, ChatInputCommandInteraction } from 'discord.js';
import { memberHasOperatorRole } from '../../../shared/interaction';

export const helpCommand = new SlashCommandBuilder()
  .setName('help')
  .setDescription('Bot のコマンドの使い方を表示します（開催日に手で実行するものと、その他の一覧）');

type CommandLine = readonly [command: string, summary: string];

/** 運営ロールがなくても使えるコマンド。 */
const EVERYONE_COMMANDS: readonly CommandLine[] = [
  ['/lt-apply', 'LT（ライトニングトーク）に応募します'],
  ['/lt-material', 'LT の告知に使う素材（タイトルスライド・アイコン）を登録します'],
  ['/pdf-slides', 'PDF を、VRChat の動画プレイヤーで流せるスライドの動画にします'],
  ['/help', 'この説明を出します'],
];

/**
 * 開催日に手で実行するもの以外の、運営向けのコマンド（参考の一覧）。
 * コマンドを足したら、ここか上の一覧に並べる（漏れは __tests__/help.test.ts が見つける）。
 */
const OTHER_COMMANDS: readonly { heading: string; lines: readonly CommandLine[] }[] = [
  {
    heading: '自動で動かなかったとき・やり直すとき',
    lines: [
      ['/confirm-meetup', '開催確認の YES / NO ボタンを出し直します'],
      ['/pre-announce', '事前告知（X）を出します'],
      ['/slides', '司会進行スライドを取り直します'],
      ['/event-calendar', 'VRChat イベントカレンダーに登録・削除します'],
      ['/vrc-event', 'VRChat グループのイベントを登録・削除します'],
      ['/discord-event', 'Discord のイベントを作成・削除します'],
    ],
  },
  {
    heading: '確認',
    lines: [
      ['/status', 'Bot の設定と今週の状況、自動で動く時刻を確かめます'],
      ['/check-permissions', 'Bot がチャンネルで必要な権限を持っているか確かめます'],
    ],
  },
  {
    heading: 'そのほか',
    lines: [
      ['/shift', 'シフト表を出します（`board`）。担当を直接決める・外すのは `set` / `clear`'],
      ['/notice', '決めた日時に 1 回だけ出す告知を予約します（管理画面でもできます）'],
      ['/generate-lt-image', 'LT の告知画像を手で作ります'],
    ],
  },
];

const formatLines = (lines: readonly CommandLine[]) =>
  lines.map(([command, summary]) => `・\`${command}\` — ${summary}`);

/** /help の本文。運営ロールがない人には、誰でも使えるコマンドだけを出す。 */
export function helpText(isOperator: boolean): string {
  if (!isOperator) {
    return [
      '📖 **エンジニア集会 Bot のコマンド**',
      '',
      ...formatLines(EVERYONE_COMMANDS),
    ].join('\n');
  }

  return [
    '📖 **エンジニア集会 Bot のコマンド**',
    '',
    '🔴 **開催日に手で実行するもの（この順に）**',
    '**1.** `/create-instance production:True`',
    '　VRChat のインスタンスを作ります。結果に付くボタンで、自分への招待やサブアカウントの入室ができます。',
    '**2.** `/post-announcement production:True`',
    '　開催の告知を X・Discord・VRChat グループに出します。必ず `/create-instance` のあとに実行します。',
    '⚠️ `production:True` を付けないとテストになり、本番には出ません。',
    '',
    '🟡 **はじめに 1 回だけ**',
    '・`/vrc-link set` — 自分の VRChat アカウントを登録します。`/create-instance` の招待が自分に届くようになります。',
    '',
    '🟢 **自動で動くもの（コマンドは打たなくてよい）**',
    '・開催確認（毎週はじめ）— 運営チャンネルに届く **YES / NO のボタンだけは手で押します**。YES でイベントの登録と司会進行スライドの投稿まで進みます。',
    '・事前告知（開催の前日）— YES の週だけ X に出ます。',
    '・シフトのリマインド — 担当に DM で届きます。',
    '',
    '📋 **その他のコマンド（参考）**',
    ...OTHER_COMMANDS.flatMap(({ heading, lines }) => [`__${heading}__`, ...formatLines(lines)]),
    '__誰でも使える__',
    ...formatLines(EVERYONE_COMMANDS),
  ].join('\n');
}

export async function handleHelpCommand(interaction: ChatInputCommandInteraction) {
  await interaction.reply({ content: helpText(memberHasOperatorRole(interaction.member)), ephemeral: true });
}
