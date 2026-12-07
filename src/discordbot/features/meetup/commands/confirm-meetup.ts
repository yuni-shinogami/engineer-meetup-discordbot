import { SlashCommandBuilder, ChatInputCommandInteraction, ButtonInteraction } from 'discord.js';
import { config } from '../../../config';
import { storage } from '../../../storage';
import { CONFIRM_MEETUP_YES, buildLatePreAnnounceRow, rememberConfirmMessage, sendConfirmMeetupToChannel } from '../meetup';
import { triggerPreAnnounce } from '../weekly';
import { requireOperatorRole, formatError } from '../../../shared/interaction';
import { postSlidesToChannel } from '../../slides/index';
import { deleteFromVrceve, registerOnVrceve } from '../../calendar/index';
import { deleteVrcEvent, registerVrcEvent } from '../../calendar/index';
import { deleteDiscordEvent, registerDiscordEvent } from '../../calendar/index';

export const confirmMeetupCommand = new SlashCommandBuilder()
  .setName('confirm-meetup')
  .setDescription('今週のエンジニア集会を開催するか確認します（YES/NOボタンを運営チャンネルに送信）')
  .addBooleanOption(option =>
    option.setName('production')
      .setDescription('本番チャンネルで実行する場合はTrueにしてください（デフォルトはFalse: テストチャンネル）')
  );

export async function handleConfirmMeetupCommand(interaction: ChatInputCommandInteraction) {
  if (!await requireOperatorRole(interaction)) return;
  await interaction.deferReply({ ephemeral: true });

  const isProd = interaction.options.getBoolean('production') ?? false;
  const channelId = isProd ? config.operationsChannelId : config.testChannelId;

  try {
    const messageId = await sendConfirmMeetupToChannel(interaction.client, channelId);
    // 本番に送り直したら、それを最新の開催確認にする（前のものは締め切る）
    if (isProd) await rememberConfirmMessage(interaction.client, channelId, messageId);
    await interaction.editReply(`✅ 開催確認を送信しました。${isProd ? '運営チャンネル' : 'テストチャンネル'}を確認してください。`);
  } catch (error) {
    console.error('handleConfirmMeetupCommand failed:', error);
    await interaction.editReply(formatError(error));
  }
}

// 開催確認の後の処理を 1 つずつ動かすための待ち行列（プロセスの中だけ。Bot は 1 つしか動かさない）
let afterAnswerQueue: Promise<unknown> = Promise.resolve();

export function runAfterAnswer<T>(fn: () => Promise<T>): Promise<T> {
  const run = afterAnswerQueue.then(fn, fn);
  afterAnswerQueue = run.catch(() => undefined);
  return run;
}

export async function handleConfirmMeetupButton(interaction: ButtonInteraction) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;

  const isYes = interaction.customId === CONFIRM_MEETUP_YES;
  const isProd = interaction.channelId !== config.testChannelId;

  // 最新の開催確認だけを受け付ける。古い開催確認（二重に送られたもの・前の週のもの）で答えると、
  // 今週の状態が変わってしまい、答えたメッセージとも食い違う
  if (isProd && storage.confirmMessageId && interaction.message.id !== storage.confirmMessageId) {
    await interaction.update({
      content: `${interaction.message.content}\n\n⚠️ この開催確認は古いものなので受け付けませんでした。最新の開催確認で答えてください。`,
      components: [],
    });
    return;
  }
  // テストチャンネルでの回答は本番の週の状態に触れない（テストの NO で本番の告知が止まらないように）
  if (isProd) {
    storage.isScheduled = isYes;
    storage.confirmAnswered = true;
  }

  // 事前告知の時刻（木19時）を過ぎてから YES になった週は自動投稿が走らないので、その場で投稿を促す
  const isLate = isYes && storage.preAnnounceMissed && !storage.announcement(isProd).preAnnouncePostUrl;

  const answer = isYes ? 'YES (開催する)' : 'NO (開催しない)';
  const result = !isYes
    ? '今週の自動告知は行いません。'
    : isLate
      ? '⚠️ 事前告知の時刻を過ぎているため自動投稿されません。下のボタンから投稿してください。'
      : '木曜19時に事前告知を自動投稿します。';

  await interaction.update({
    content: `【確認】今週エンジニア集会やる？\n→ **${answer}** が選択されました。${result}\n\n<@${interaction.user.id}> が選択しました。`,
    components: isLate ? [buildLatePreAnnounceRow(isProd)] : [],
  });

  // スライド・カレンダー・イベントの処理は時間がかかるので、ボタンへの返事を済ませてから 1 つずつ動かす。
  // 2 人がほぼ同時に押しても、前の処理が終わってから次が動くので、2 回目は「作成済み」で止まる
  await runAfterAnswer(() => afterAnswer(interaction, isYes, isProd));
}

/** YES・NO の後の処理（スライド・カレンダー・イベント）。runAfterAnswer で 1 つずつ動かす */
async function afterAnswer(interaction: ButtonInteraction, isYes: boolean, isProd: boolean) {
  // 開催が決まった時点で司会進行スライドを配る。当日までに司会が中身を確認できるよう、
  // 事前告知（木19時）ではなくここに置いている。失敗は postSlidesToChannel 側で握るので、開催確認の応答は妨げない。
  if (isYes && config.canvaAutoPostSlides && interaction.channelId) {
    // 本番では同じ開催確認で 2 回配らない（もう一度出したいときは /slides）
    const key = isProd ? storage.confirmMessageId ?? interaction.message.id : null;
    if (key && storage.slidesPostedFor === key) {
      await interaction.followUp({ content: '📄 今週の司会進行スライドは配布済みです（もう一度出すときは `/slides`）。' })
        .catch(error => console.error('Failed to report slides:', error));
    } else if (await postSlidesToChannel(interaction.client, interaction.channelId) && key) {
      storage.slidesPostedFor = key;
    }
  }

  // 開催が決まったら VRChat イベントカレンダーに登録し、取りやめたら削除する。
  // フォームの入力に 30 秒ほどかかるので、結果は後から同じチャンネルに流す（失敗しても開催確認の応答は妨げない）
  const report = isYes ? await registerOnVrceve(isProd) : isProd ? await deleteFromVrceve() : null;
  if (report) {
    await interaction.followUp({ content: report.content, files: report.files ?? [] }).catch(error =>
      console.error('Failed to report vrceve result:', error));
  }

  // VRChat のグループのイベント（VRChat の「イベント」に載る）も同じく、開催が決まったら作り、取りやめたら消す
  const eventReport = isYes ? await registerVrcEvent(isProd) : isProd ? await deleteVrcEvent() : null;
  if (eventReport) {
    await interaction.followUp({ content: eventReport }).catch(error =>
      console.error('Failed to report VRChat event result:', error));
  }

  // Discord のイベントも、毎週の繰り返しではなく、開催が決まった週の分だけ作る
  const discordReport = isYes
    ? await registerDiscordEvent(interaction.client, isProd)
    : isProd ? await deleteDiscordEvent(interaction.client) : null;
  if (discordReport) {
    const report = typeof discordReport === 'string' ? { content: discordReport } : discordReport;
    await interaction.followUp({ content: report.content, files: report.files ?? [] }).catch(error =>
      console.error('Failed to report Discord event result:', error));
  }
}

export async function handleLatePreAnnounceButton(interaction: ButtonInteraction, args: string[]) {
  if (!await requireOperatorRole(interaction, '❌ このボタンを押す権限がありません。')) return;

  const isProd = args[0] === 'prod';
  const base = interaction.message.content;

  // ボタンを押すまでの間に NO へ変えた、/pre-announce で手動投稿した、といった場合に二重投稿しない
  const skipReason = !storage.isScheduled
    ? '今週の開催予定が取り消されているため投稿しませんでした。'
    : storage.announcement(isProd).preAnnouncePostUrl
      ? `事前告知は投稿済みです。\n${storage.announcement(isProd).preAnnouncePostUrl}`
      : null;
  if (skipReason) {
    await interaction.update({ content: `${base}\n\nℹ️ ${skipReason}`, components: [] });
    return;
  }

  await interaction.update({
    content: `${base}\n\n⏳ <@${interaction.user.id}> が事前告知を投稿しています…`,
    components: [],
  });
  // 結果（投稿 URL・失敗・LT 告知）は定期実行と同じく運営チャンネルに流れる
  await triggerPreAnnounce(interaction.client, isProd);
  await interaction.editReply({
    content: storage.announcement(isProd).preAnnouncePostUrl
      ? `${base}\n\n✅ <@${interaction.user.id}> が事前告知を投稿しました。\n${storage.announcement(isProd).preAnnouncePostUrl}`
      : `${base}\n\n❌ 事前告知の投稿に失敗しました。\`/pre-announce\` で再実行してください。`,
  });
}
