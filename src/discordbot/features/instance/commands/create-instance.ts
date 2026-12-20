import { ActionRowBuilder, ButtonBuilder, SlashCommandBuilder, ChatInputCommandInteraction } from 'discord.js';
import { config } from '../../../config';
import { storage } from '../../../storage';
import { vrcLinkStore } from '../vrc-links';
import { isVrcLauncherConfigured, joinSubButton } from '../vrc-launcher';
import { describeQueue } from '../instance-queue';
import { liveStartButton } from '../live';
import { isLtRecorderConfigured, ltRecordStartButton, pedestalButton, radioPrepButton, standbyButton } from '../lt-recorder';
import { describeInvites, inviteMeButton } from '../vrc-invite';
import { requireOperatorRole, formatError } from '../../../shared/interaction';
import { formatDateKey } from '../../../shared/meetup-dates';
import { shiftHostOn } from '../../shift/index';
import {
  AuthError,
  createInstance,
  InviteTarget,
  registerInstance,
} from '../../../../vrchat/createInstance';

export const createInstanceCommand = new SlashCommandBuilder()
  .setName('create-instance')
  .setDescription('VRChat インスタンスを作成し、招待URLを取得します（告知は行いません）')
  .addBooleanOption(option =>
    option.setName('production')
      .setDescription('本番環境で実行する場合はTrueにしてください（デフォルトはFalse: テストモード）')
  )
  .addStringOption(option =>
    option.setName('url')
      .setDescription('ゲーム内で自分で建てたインスタンスの URL。指定すると作成せず、このインスタンスを登録します')
  );

export async function handleCreateInstanceCommand(interaction: ChatInputCommandInteraction) {
  if (!await requireOperatorRole(interaction)) return;
  if (interaction.deferred || interaction.replied) return;
  await interaction.deferReply();

  const isProd = interaction.options.getBoolean('production') ?? false;
  const url = interaction.options.getString('url');
  const link = vrcLinkStore.get(interaction.user.id);
  const extraInvites: InviteTarget[] = link
    ? [{ userId: link.vrcUserId, label: 'あなた' }]
    : [];
  // 本番では、今日の主催の担当（シフト）にも招待を送る。作った本人が担当なら、上の招待で足りる
  const shiftHost = isProd ? shiftHostOn(formatDateKey(new Date())) : null;
  const otherHost = shiftHost && shiftHost !== interaction.user.id ? shiftHost : null;
  const hostLink = otherHost ? vrcLinkStore.get(otherHost) : undefined;
  if (hostLink) extraInvites.push({ userId: hostLink.vrcUserId, label: '今日の主催の担当' });

  try {
    const mode = isProd ? '🚀本番' : '🧪テスト';
    await interaction.editReply(url
      ? `インスタンスを登録しています (${mode}モード)...`
      : `インスタンスを起動しています (${mode}モード)...`);
    // URL があれば、ゲーム内で建てたインスタンスを作成したものと同じ扱いにする（その後の流れは共通）
    const result = url
      ? await registerInstance(isProd, config.vrcStateDir, url, { extraInvites })
      : { ...await createInstance(isProd, config.vrcStateDir, { extraInvites }), warnings: [] };
    console.log(`Instance ${url ? 'registered' : 'created'}: ${result.inviteUrl}`);

    // テストのインスタンスは別に控える（本番の /post-announcement が告知する URL を上書きしない）
    storage.announcement(isProd).lastInviteUrl = result.inviteUrl;

    const lines = [
      `✅ インスタンスが${url ? '登録' : '作成'}されました！ (${isProd ? '本番' : 'テスト'})`,
      ...result.warnings.map(warning => `⚠️ ${warning}`),
      '',
      `**招待URL:** ${result.inviteUrl}`,
      describeQueue(result.queueEnabled),
      ...describeInvites(result.invites),
    ];
    if (!link) {
      lines.push(
        'ℹ️ VRChat アカウントが未登録のため、あなたへの招待はスキップしました。',
        '`/vrc-link set` にプロフィールURLを貼って登録すると、次回から自動で招待が飛びます。',
      );
    }
    if (otherHost && !hostLink) {
      lines.push(
        `ℹ️ 今日の主催の担当 <@${otherHost}> さんは VRChat アカウントが未登録のため、招待をスキップしました`
        + '（本人が `/vrc-link set` で登録すると、次回から招待が飛びます）。',
      );
    }

    const buttons = [
      inviteMeButton(result.location),
      ...(isVrcLauncherConfigured() ? [joinSubButton(result.location)] : []),
      ...(isLtRecorderConfigured() ? [ltRecordStartButton(result.location, isProd), radioPrepButton(result.location)] : []),
    ];
    // ボタンは 1 行 5 個まで。サブアカウントを動かすボタンと配信のボタンは 2 行目に置く
    const subButtons = isLtRecorderConfigured()
      ? [standbyButton(result.location), pedestalButton(result.location), liveStartButton()]
      : [];
    await interaction.editReply({
      content: lines.join('\n'),
      components: [buttons, subButtons]
        .filter(row => row.length > 0)
        .map(row => new ActionRowBuilder<ButtonBuilder>().addComponents(row)),
    });
  } catch (error) {
    console.error('handleCreateInstanceCommand failed:', error);
    if (error instanceof AuthError) {
      await interaction.editReply(`❌ VRChat 認証エラー: ${error.message}`);
    } else {
      await interaction.editReply(formatError(error));
    }
  }
}
