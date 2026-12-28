import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalBuilder,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { config } from '../../../config';
import { buildCustomId } from '../../../interactions';
import { formatError, requireOperatorRole } from '../../../shared/interaction';
import { contentProblems, formatWhen, formatWhenInput, isStaggered, NOTICE_TEXT_MAX, parseWhen, retryTargets, unpostedTargets, VRCHAT_TITLE_MAX } from '../notice';
import { postNotice } from '../post';
import { NOTICE_IMAGE_MAX_BYTES, NoticeImageError, noticeImageExtension, noticeStore } from '../store';
import { Notice, NOTICE_TARGETS, NoticeTarget } from '../types';
import { noticeLine, noticeView } from '../view';

export const NOTICE_ADD_MODAL = 'notice:add-modal';
export const NOTICE_EDIT_MODAL = 'notice:edit-modal';
export const NOTICE_RETIME_MODAL = 'notice:retime-modal';

const WHEN_HINT = '出す日時（例: 12/25 20:00 または 2026-12-25 20:00）';

export const noticeCommand = new SlashCommandBuilder()
  .setName('notice')
  .setDescription('いつもの告知とは別に、決めた日時に 1 回だけ出す告知を予約します')
  .addSubcommand(sub => sub
    .setName('add')
    .setDescription('告知を予約します。このあと開く入力欄に文面を書きます')
    .addStringOption(option => option.setName('when').setDescription(WHEN_HINT).setRequired(true))
    .addBooleanOption(option => option.setName('x').setDescription('X に出す'))
    .addBooleanOption(option => option.setName('discord').setDescription('Discord のお知らせチャンネルに出す'))
    .addBooleanOption(option => option.setName('vrchat').setDescription('VRChat グループの掲示板に出す'))
    .addAttachmentOption(option => option.setName('image').setDescription('添付する画像（X と Discord に付けます。5MB まで）'))
    .addBooleanOption(option => option.setName('production')
      .setDescription('本番に出す場合はTrueにしてください（デフォルトはFalse: テスト用のアカウントとチャンネルに出す）'))
    .addBooleanOption(option => option.setName('mention')
      .setDescription('Discord でお知らせのロールにメンションする（デフォルトはTrue）'))
    .addBooleanOption(option => option.setName('vrchat-notify')
      .setDescription('VRChat グループのメンバーに通知を飛ばす（デフォルトはTrue）')))
  .addSubcommand(sub => sub
    .setName('list')
    .setDescription('予約している告知と、出せなかった告知の一覧を出します'))
  .addSubcommand(sub => sub
    .setName('show')
    .setDescription('予約した告知の内容と、直す・取り消すボタンを出します')
    .addStringOption(option => option.setName('id').setDescription('告知の ID（/notice list に出る 6 文字）').setRequired(true)));

/** /notice add で選んだ内容。文面の入力欄（モーダル）が送られるまで控えておく。 */
interface PendingNotice {
  at: Date;
  targets: NoticeTarget[];
  isProd: boolean;
  mention: boolean;
  vrchatNotify: boolean;
  imageUrl: string | null;
  channelId: string;
  expiresAt: number;
}

/** 入力欄を開いたまま放っておかれた控えは、この時間で捨てる。 */
const PENDING_TTL_MS = 30 * 60 * 1000;
const pending = new Map<string, PendingNotice>();

/** テスト用。控えを空にする */
export function resetPendingNotices(): void {
  pending.clear();
}

function textInput(id: string, label: string, style: TextInputStyle, required: boolean, maxLength: number, value?: string | null) {
  const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(maxLength);
  if (value) input.setValue(value);
  return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
}

function contentModal(customId: string, title: string, current?: Notice): ModalBuilder {
  return new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(
    textInput('text', '本文（Discord。下の欄が空なら X・VRChat にも）', TextInputStyle.Paragraph, true, NOTICE_TEXT_MAX, current?.text),
    textInput('x_text', 'X 用の本文（空なら本文と同じ。全角 140 文字まで）', TextInputStyle.Paragraph, false, 280, current?.xText),
    textInput('vrchat_text', 'VRChat グループ用の本文（空なら本文と同じ）', TextInputStyle.Paragraph, false, NOTICE_TEXT_MAX, current?.vrchatText),
    textInput('vrchat_title', 'VRChat グループのタイトル（空なら本文の 1 行目）', TextInputStyle.Short, false, VRCHAT_TITLE_MAX, current?.vrchatTitle),
  );
}

function readContent(interaction: ModalSubmitInteraction) {
  const field = (id: string) => interaction.fields.getTextInputValue(id).trim();
  return {
    text: field('text'),
    xText: field('x_text') || null,
    vrchatText: field('vrchat_text') || null,
    vrchatTitle: field('vrchat_title') || null,
  };
}

async function handleAdd(interaction: ChatInputCommandInteraction) {
  const now = new Date();
  const whenText = interaction.options.getString('when', true);
  const at = parseWhen(whenText, now);
  if (!at) {
    await interaction.reply({ content: `❌ 日時を読めませんでした: ${whenText}（例: 12/25 20:00 または 2026-12-25 20:00）`, ephemeral: true });
    return;
  }
  if (at.getTime() <= now.getTime()) {
    await interaction.reply({ content: `❌ ${formatWhen(at)} はもう過ぎています。`, ephemeral: true });
    return;
  }
  const targets = NOTICE_TARGETS.filter(target => interaction.options.getBoolean(target) === true);
  if (targets.length === 0) {
    await interaction.reply({ content: '❌ 出し先を 1 つ以上選んでください（`x`・`discord`・`vrchat` を True にする）。', ephemeral: true });
    return;
  }
  const image = interaction.options.getAttachment('image');
  if (image && !noticeImageExtension(image.contentType)) {
    await interaction.reply({ content: '❌ 対応していない画像形式です。PNG / JPEG / WebP / GIF のいずれかでお願いします。', ephemeral: true });
    return;
  }
  if (image && image.size > NOTICE_IMAGE_MAX_BYTES) {
    await interaction.reply({ content: '❌ 画像が大きすぎます。X に添付できる 5MB 以下にしてください。', ephemeral: true });
    return;
  }

  for (const [userId, entry] of pending) {
    if (entry.expiresAt < now.getTime()) pending.delete(userId);
  }
  pending.set(interaction.user.id, {
    at,
    targets,
    isProd: interaction.options.getBoolean('production') ?? false,
    mention: interaction.options.getBoolean('mention') ?? true,
    vrchatNotify: interaction.options.getBoolean('vrchat-notify') ?? true,
    imageUrl: image?.url ?? null,
    channelId: interaction.channelId,
    expiresAt: now.getTime() + PENDING_TTL_MS,
  });
  await interaction.showModal(contentModal(NOTICE_ADD_MODAL, `告知の文面（${formatWhen(at)}）`));
}

async function handleList(interaction: ChatInputCommandInteraction) {
  const open = noticeStore.list().filter(notice => ['draft', 'scheduled', 'posting', 'failed', 'missed'].includes(notice.status));
  const web = config.adminWebUrl ? [`管理画面（予約・一覧・編集）: ${config.adminWebUrl}`] : [];
  await interaction.reply({
    content: (open.length
      ? ['📣 **予約している告知と下書き**', ...open.map(noticeLine), '', '内容を見る・直す・取り消すときは `/notice show id:<ID>`', ...web]
      : ['ℹ️ 予約している告知はありません。`/notice add` で予約できます。', ...web]).join('\n'),
    allowedMentions: { parse: [] },
  });
}

async function handleShow(interaction: ChatInputCommandInteraction) {
  const id = interaction.options.getString('id', true).trim();
  const notice = noticeStore.get(id);
  if (!notice) {
    await interaction.reply({ content: `❌ 告知が見つかりません: ${id}（\`/notice list\` で ID を確かめてください）`, ephemeral: true });
    return;
  }
  await interaction.reply(noticeView(notice));
}

export async function handleNoticeCommand(interaction: ChatInputCommandInteraction) {
  if (!await requireOperatorRole(interaction)) return;
  const sub = interaction.options.getSubcommand();
  if (sub === 'add') await handleAdd(interaction);
  else if (sub === 'list') await handleList(interaction);
  else await handleShow(interaction);
}

/** /notice add の文面の入力欄が送られたら、画像を保存して予約し、内容の確認を出す。 */
export async function handleNoticeAddModal(interaction: ModalSubmitInteraction) {
  if (!await requireOperatorRole(interaction, '❌ この操作をする権限がありません。')) return;
  const entry = pending.get(interaction.user.id);
  if (!entry || entry.expiresAt < Date.now()) {
    await interaction.reply({ content: '❌ 入力の控えが残っていません（時間がたったか、Bot が再起動しました）。もう一度 `/notice add` からお願いします。', ephemeral: true });
    return;
  }
  const content = readContent(interaction);
  const problems = contentProblems({ ...content, targets: entry.targets });
  if (entry.at.getTime() <= Date.now()) problems.push(`${formatWhen(entry.at)} はもう過ぎています。`);
  if (problems.length > 0) {
    // 入力欄は開き直せないので、書いた本文を返して、/notice add からやり直してもらう
    await interaction.reply({
      content: [
        '❌ このままでは予約できません。直して、もう一度 `/notice add` からお願いします。',
        ...problems.map(p => `・${p}`),
        '',
        '書いた本文:',
        content.text.slice(0, 1500),
      ].join('\n'),
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply();
  try {
    pending.delete(interaction.user.id);
    const id = noticeStore.newId();
    const imagePath = entry.imageUrl ? await noticeStore.saveImage(id, entry.imageUrl) : null;
    const notice = noticeStore.add(id, {
      isProd: entry.isProd,
      at: entry.at.toISOString(),
      ...content,
      targets: entry.targets,
      mention: entry.mention,
      vrchatNotify: entry.vrchatNotify,
      imagePath,
      createdBy: interaction.user.id,
      channelId: entry.channelId,
    });
    const view = noticeView(notice);
    await interaction.editReply({
      ...view,
      content: [`✅ 告知を予約しました。${formatWhen(entry.at)} に自動で出します。`, '', view.content].join('\n'),
      files: imagePath ? [new AttachmentBuilder(imagePath)] : [],
    });
  } catch (error) {
    console.error('handleNoticeAddModal failed:', error);
    await interaction.editReply(error instanceof NoticeImageError ? `❌ ${error.message}` : formatError(error));
  }
}

/** ボタンの告知を取り出す。見つからない・その操作ができない状態なら、押した本人に知らせて null を返す。 */
async function noticeFor(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  args: string[],
  allowed: Notice['status'][],
): Promise<Notice | null> {
  if (!await requireOperatorRole(interaction, '❌ この操作をする権限がありません。')) return null;
  const notice = noticeStore.get(args[0] ?? '');
  if (!notice) {
    await interaction.reply({ content: '❌ この告知は見つかりません。', ephemeral: true });
    return null;
  }
  if (!allowed.includes(notice.status)) {
    await interaction.reply({ content: `ℹ️ この告知は、いまの状態ではこの操作ができません。\`/notice show id:${notice.id}\` で今の状態を確かめてください。`, ephemeral: true });
    return null;
  }
  return notice;
}

/** モーダルの結果を、ボタンの付いていたメッセージに反映する。 */
async function refresh(interaction: ModalSubmitInteraction, notice: Notice) {
  if (interaction.isFromMessage()) await interaction.update(noticeView(notice));
  else await interaction.reply(noticeView(notice));
}

export async function handleNoticeEditButton(interaction: ButtonInteraction, args: string[]) {
  const notice = await noticeFor(interaction, args, ['scheduled']);
  if (!notice) return;
  await interaction.showModal(contentModal(buildCustomId(NOTICE_EDIT_MODAL, notice.id), '告知の文面を直す', notice));
}

export async function handleNoticeEditModal(interaction: ModalSubmitInteraction, args: string[]) {
  const notice = await noticeFor(interaction, args, ['scheduled']);
  if (!notice) return;
  const content = readContent(interaction);
  // もう出した出し先の文面は変わらないので、これから出す出し先だけを確かめる
  const problems = contentProblems({ ...content, targets: unpostedTargets(notice) });
  if (problems.length > 0) {
    await interaction.reply({ content: ['❌ このままでは直せません（元の文面のままです）。', ...problems.map(p => `・${p}`)].join('\n'), ephemeral: true });
    return;
  }
  await refresh(interaction, noticeStore.update(notice.id, content));
}

/** 出し先ごとに日時を分けた告知は、1 つの入力欄では直せない。押した本人に知らせて true を返す。 */
async function rejectStaggered(interaction: ButtonInteraction | ModalSubmitInteraction, notice: Notice): Promise<boolean> {
  if (!isStaggered(notice)) return false;
  await interaction.reply({
    content: `ℹ️ この告知は出し先ごとに日時を分けているので、日時は管理画面で変えてください。${config.adminWebUrl ?? ''}`,
    ephemeral: true,
  });
  return true;
}

export async function handleNoticeRetimeButton(interaction: ButtonInteraction, args: string[]) {
  const notice = await noticeFor(interaction, args, ['scheduled']);
  if (!notice || await rejectStaggered(interaction, notice)) return;
  await interaction.showModal(
    new ModalBuilder().setCustomId(buildCustomId(NOTICE_RETIME_MODAL, notice.id)).setTitle('告知の日時を変える').addComponents(
      textInput('when', '出す日時（例: 12/25 20:00）', TextInputStyle.Short, true, 20, notice.at ? formatWhenInput(new Date(notice.at)) : null),
    ),
  );
}

export async function handleNoticeRetimeModal(interaction: ModalSubmitInteraction, args: string[]) {
  const notice = await noticeFor(interaction, args, ['scheduled']);
  if (!notice || await rejectStaggered(interaction, notice)) return;
  const whenText = interaction.fields.getTextInputValue('when');
  const at = parseWhen(whenText);
  if (!at || at.getTime() <= Date.now()) {
    await interaction.reply({
      content: at ? `❌ ${formatWhen(at)} はもう過ぎています（元の日時のままです）。` : `❌ 日時を読めませんでした: ${whenText}（元の日時のままです）`,
      ephemeral: true,
    });
    return;
  }
  await refresh(interaction, noticeStore.update(notice.id, { at: at.toISOString() }));
}

export async function handleNoticeCancelButton(interaction: ButtonInteraction, args: string[]) {
  const notice = await noticeFor(interaction, args, ['scheduled', 'failed', 'missed']);
  if (!notice) return;
  await interaction.update(noticeView(noticeStore.update(notice.id, { status: 'cancelled' })));
}

/** 出せなかった出し先・時刻を過ぎて出さなかった告知を、今すぐ出す。出せた出し先にはもう出さない。 */
export async function handleNoticeRunButton(interaction: ButtonInteraction, args: string[]) {
  const notice = await noticeFor(interaction, args, ['scheduled', 'failed', 'missed']);
  if (!notice) return;
  const targets = retryTargets(notice);
  if (targets.length === 0) {
    await interaction.reply({ content: 'ℹ️ 出し直す出し先はありません。', ephemeral: true });
    return;
  }
  await interaction.deferUpdate();
  try {
    const result = await postNotice(interaction.client, notice.id, targets);
    if (!result) {
      await interaction.followUp({ content: 'ℹ️ この告知は、いま投稿しているところか、もう出し終わっています。', ephemeral: true });
      return;
    }
    await interaction.editReply(noticeView(result.notice));
    await interaction.followUp({
      content: [result.notice.status === 'done' || targets.every(target => result.notice.results[target]?.ref) ? '✅ 告知を出しました。' : '⚠️ 出せなかった出し先があります。', ...result.lines].join('\n'),
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error('handleNoticeRunButton failed:', error);
    await interaction.followUp({ content: formatError(error), ephemeral: true });
  }
}
