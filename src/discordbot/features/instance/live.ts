import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { buildCustomId } from '../../interactions';
import { formatError, requireOperatorRole } from '../../shared/interaction';
import { formatDateKey, formatSlashDate } from '../../shared/meetup-dates';
import { callRecorder } from './lt-recorder';

/**
 * ゆにSub（録画 PC）の OBS から、集会の YouTube チャンネルに限定公開でライブ配信する。
 * コラボ企画や、普段のイベントで急に配信したくなったとき用。ゆにSub の配信用画面を LT 録画と同じ 4 アングルにし、
 * 録画 PC の OBS に LT 動画の本編と同じレイアウト（スライド・右の帯に QR と登壇者・下の帯にタイトル）を組んで配信する。
 *
 * 「🔴 配信開始」→ タイトルを入れるモーダル → 録画 PC が枠を作って配信を始める →「⏹ 配信終了」で止める。
 * 配信中は「🖥️ スライド」「📺 右上のセル」で大きな画面に出す 4 アングルの枠を、「1 スライドのアップ」「2 会場の引き」
 * 「3 手持ちカメラ」で右上のセルに出すアングル（ゆにSub の数字キー）を切り替えられる。
 */
export const LIVE_START_BUTTON = 'live:start';
export const LIVE_START_MODAL = 'live:start-modal';
export const LIVE_END_BUTTON = 'live:end';
export const LIVE_END_CONFIRM = 'live:end-ok';
/** 大きな画面に出す枠の切り替え。引数は slide（左下のスライド）か camera（右上のセル） */
export const LIVE_VIEW_BUTTON = 'live:view';
/** 右上のセルに出すアングルの切り替え。引数はゆにSub の数字キー */
export const LIVE_ANGLE_BUTTON = 'live:angle';

/** 大きな画面に出せる枠と、ボタンの名前。 */
const LIVE_VIEWS = {
  slide: '🖥️ スライド',
  camera: '📺 右上のセル',
} as const;
type LiveView = keyof typeof LIVE_VIEWS;

/** 右上のセルのアングル（ゆにSub の数字キー）と、ボタンの名前。 */
const LIVE_ANGLES: Record<number, string> = {
  1: '1 スライドのアップ',
  2: '2 会場の引き',
  3: '3 手持ちカメラ',
};

/** 録画 PC が返す、今の大きな画面と右上のセルのアングル（わからなければ null）。 */
interface LiveState {
  view?: string | null;
  angle?: number | null;
}

/** タイトルの初期値に入れる集会名。 */
const EVENT_NAME = 'エンジニア集会';

export function liveStartButton(): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(LIVE_START_BUTTON)
    .setLabel('🔴 配信開始')
    .setStyle(ButtonStyle.Secondary);
}

/** 配信中の操作のボタン。今出している枠とアングルのボタンを青くする */
export function liveRows(state: LiveState): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      (Object.keys(LIVE_VIEWS) as LiveView[]).map(view => new ButtonBuilder()
        .setCustomId(buildCustomId(LIVE_VIEW_BUTTON, view))
        .setLabel(LIVE_VIEWS[view])
        .setStyle(view === (state.view ?? 'slide') ? ButtonStyle.Primary : ButtonStyle.Secondary)),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      Object.entries(LIVE_ANGLES).map(([angle, label]) => new ButtonBuilder()
        .setCustomId(buildCustomId(LIVE_ANGLE_BUTTON, angle))
        .setLabel(`右上: ${label}`)
        .setStyle(Number(angle) === state.angle ? ButtonStyle.Primary : ButtonStyle.Secondary)),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(LIVE_END_BUTTON).setLabel('⏹ 配信終了').setStyle(ButtonStyle.Danger),
    ),
  ];
}

export function buildLiveModal(now: Date = new Date()): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(LIVE_START_MODAL)
    .setTitle('YouTube ライブ（限定公開）')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('配信のタイトル')
        .setDescription('集会の YouTube チャンネルに限定公開で、LT 動画と同じレイアウトで配信します。タイトルは画面の下の帯にも出ます')
        .setTextInputComponent(new TextInputBuilder()
          .setCustomId('title')
          .setStyle(TextInputStyle.Short)
          .setValue(`${EVENT_NAME} ライブ配信 ${formatSlashDate(formatDateKey(now))}`)
          .setMaxLength(100)
          .setRequired(true)),
      new LabelBuilder()
        .setLabel('説明欄')
        .setTextInputComponent(new TextInputBuilder()
          .setCustomId('description')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(500)
          .setRequired(false)),
    );
}

export async function handleLiveStartButton(interaction: ButtonInteraction) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;
  await interaction.showModal(buildLiveModal());
}

export async function handleLiveStartModal(interaction: ModalSubmitInteraction) {
  if (!await requireOperatorRole(interaction, '❌ この操作をする権限がありません。')) return;
  const title = interaction.fields.getTextInputValue('title').trim();
  const description = interaction.fields.getTextInputValue('description').trim();

  await interaction.deferReply();
  try {
    await interaction.editReply('🔴 ゆにSub の配信用画面と OBS のレイアウトを整え、YouTube に限定公開の枠を作って配信を始めています（1 分ほどかかります）…');
    const result = await callRecorder<{ video_id: string; scene: string; state: string | null } & LiveState>(
      'live', { title, description },
    );
    const url = `https://youtu.be/${result.video_id}`;
    await interaction.editReply({
      content: [
        result.state === 'live'
          ? `🔴 ライブ配信を始めました（限定公開）: **${title}**`
          : `🟡 配信を始めましたが、YouTube 側はまだライブになっていません（${result.state ?? '状態不明'}）。少し待ってから URL を開いて確かめてください。`,
        url,
        `配信しているのは OBS のシーン「${result.scene}」です。URL は限定公開なので、共有する場所に気をつけてください。`,
      ].join('\n'),
      // 配信はスライドを大きく出して始まり、右上のセルは LT 録画の手順が選んだアングル
      components: liveRows(result),
    });
  } catch (error) {
    console.error('handleLiveStartModal failed:', error);
    await interaction.editReply(formatError(error));
  }
}

/** 録画 PC に切り替えを送り、押したメッセージのボタンを今の枠とアングルに合わせる。失敗したら押した本人にだけ理由を返す */
async function switchLive(interaction: ButtonInteraction, request: { view: string } | { angle: number }) {
  await interaction.deferUpdate();
  try {
    const state = await callRecorder<LiveState>('liveview', request);
    await interaction.editReply({ components: liveRows(state) });
  } catch (error) {
    console.error('switchLive failed:', error);
    await interaction.followUp({ content: formatError(error), ephemeral: true });
  }
}

/** 配信中に、大きな画面に出す枠（スライド⇔右上のセル）を切り替える */
export async function handleLiveViewButton(interaction: ButtonInteraction, args: string[]) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;
  const view = args[0];
  if (!view || !(view in LIVE_VIEWS)) return;
  await switchLive(interaction, { view });
}

/** 配信中に、右上のセルに出すアングルを、ゆにSub の数字キーで切り替える */
export async function handleLiveAngleButton(interaction: ButtonInteraction, args: string[]) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;
  const angle = Number(args[0]);
  if (!(angle in LIVE_ANGLES)) return;
  await switchLive(interaction, { angle });
}

export async function handleLiveEndButton(interaction: ButtonInteraction) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;
  await interaction.reply({
    content: 'ライブ配信を終了しますか？終了すると YouTube の枠も閉じ、同じ URL では再開できません。',
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(buildCustomId(LIVE_END_CONFIRM, interaction.message.id))
        .setLabel('配信を終了する')
        .setStyle(ButtonStyle.Danger),
    )],
    ephemeral: true,
  });
}

export async function handleLiveEndConfirm(interaction: ButtonInteraction, args: string[]) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;
  await interaction.update({ content: '⏹ 配信を終了しています…', components: [] });
  try {
    const result = await callRecorder<{ video_id: string | null; duration: string }>('endlive');
    const url = result.video_id ? ` https://youtu.be/${result.video_id}` : '';
    await interaction.editReply(`⏹ 配信を終了しました（${result.duration}）。`);
    // 開始の報告からボタンを外し、終わったことを残す
    const message = await interaction.channel?.messages.fetch(args[0] ?? '').catch(() => null);
    await message?.edit({
      content: `${message.content}\n\n⏹ 配信を終了しました（${result.duration}）。アーカイブは限定公開のまま残ります。${url}`,
      components: [],
    });
  } catch (error) {
    console.error('handleLiveEndConfirm failed:', error);
    await interaction.editReply(formatError(error));
  }
}
