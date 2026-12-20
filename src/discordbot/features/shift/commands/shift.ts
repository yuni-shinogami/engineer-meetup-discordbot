import { ButtonInteraction, ChatInputCommandInteraction, GuildMember, SlashCommandBuilder } from 'discord.js';
import { requireOperatorRole } from '../../../shared/interaction';
import { formatDateKey, formatMeetupDate, nextDateKeyForMonthDay, parseDateKey } from '../../../shared/meetup-dates';
import { isMeetupDate, memberIsStaff, refreshBoard, shiftBoard, shiftHostOn } from '../shift';
import { shiftStore } from '../store';

const DATE_HINT = '開催日（例: 12/25 または 2026-12-25）';

export const shiftCommand = new SlashCommandBuilder()
  .setName('shift')
  .setDescription('主催のシフト（その開催日に進行を担当するスタッフ）')
  .addSubcommand(sub => sub
    .setName('board')
    .setDescription('シフト表を出します。日付のボタンで、スタッフが入れる日に希望を出せます'))
  .addSubcommand(sub => sub
    .setName('set')
    .setDescription('希望を待たずに、その日の担当を決めます（運営だけ。先に決まっている人がいれば入れ替えます）')
    .addStringOption(option => option.setName('date').setDescription(DATE_HINT).setRequired(true))
    .addUserOption(option => option.setName('user').setDescription('担当するスタッフ').setRequired(true)))
  .addSubcommand(sub => sub
    .setName('clear')
    .setDescription('その日の担当を外します（運営だけ）')
    .addStringOption(option => option.setName('date').setDescription(DATE_HINT).setRequired(true)));

/** 「12/25」か「2026-12-25」を開催日の 'YYYY-MM-DD' にする。読めない・過ぎた日・開催曜日でない日は理由を返す。 */
export function resolveShiftDate(input: string, now: Date = new Date()): { date: string } | { error: string } {
  const text = input.trim();
  const monthDay = /^(\d{1,2})\/(\d{1,2})$/.exec(text);
  const date = monthDay
    ? nextDateKeyForMonthDay(Number(monthDay[1]), Number(monthDay[2]), now)
    : (parseDateKey(text) ? text : null);
  if (!date) return { error: `❌ 日付を読めませんでした: ${input}（例: 12/25 または 2026-12-25）` };
  if (date < formatDateKey(now)) return { error: `❌ ${formatMeetupDate(date)} はもう過ぎています。` };
  if (!isMeetupDate(date)) return { error: `❌ ${formatMeetupDate(date)} は開催曜日ではありません。シフトは開催曜日にだけ登録できます。` };
  return { date };
}

/** 押した人の表示名（サーバーでの名前。無ければアカウントの名前）。管理画面に名前で出すために控える。 */
function displayNameOf(interaction: ButtonInteraction): string {
  const member = interaction.member;
  const nick = member instanceof GuildMember ? member.displayName : member?.nick;
  return nick ?? interaction.user.globalName ?? interaction.user.username;
}

export async function handleShiftCommand(interaction: ChatInputCommandInteraction) {
  const sub = interaction.options.getSubcommand();

  if (sub === 'board') {
    if (!memberIsStaff(interaction.member)) {
      await interaction.reply({ content: '❌ シフト表は、スタッフのロールが付いている人だけが出せます。', ephemeral: true });
      return;
    }
    // 出した表を、最後に出したシフト表として控える（承認されたら、この表に反映する）
    const message = await interaction.reply({ ...shiftBoard(), fetchReply: true });
    shiftStore.board = { channelId: message.channelId, messageId: message.id };
    return;
  }

  if (!await requireOperatorRole(interaction)) return;
  const resolved = resolveShiftDate(interaction.options.getString('date', true));
  if ('error' in resolved) {
    await interaction.reply({ content: resolved.error, ephemeral: true });
    return;
  }
  const { date } = resolved;

  if (sub === 'set') {
    const user = interaction.options.getUser('user', true);
    if (!memberIsStaff(interaction.options.getMember('user'))) {
      await interaction.reply({
        content: `❌ <@${user.id}> さんにはスタッフのロールが付いていません。先にロールを付けてください。`,
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
      return;
    }
    const previous = shiftStore.get(date);
    shiftStore.set(date, user.id, interaction.user.id);
    shiftStore.rememberName(user.id, user.globalName ?? user.username);
    const replaced = previous && previous.userId !== user.id ? `（<@${previous.userId}> さんから入れ替え）` : '';
    await interaction.reply({
      content: `✅ ${formatMeetupDate(date)} の主催の担当を <@${user.id}> さんにしました${replaced}。`,
      allowedMentions: { users: [user.id] },
    });
    await refreshBoard(interaction.client);
    return;
  }

  // clear
  const previous = shiftStore.get(date);
  if (!shiftStore.clear(date)) {
    await interaction.reply({ content: `ℹ️ ${formatMeetupDate(date)} は、もともと担当が決まっていません。`, ephemeral: true });
    return;
  }
  await interaction.reply({
    content: `✅ ${formatMeetupDate(date)} の主催の担当（<@${previous!.userId}> さん）を外しました。`,
    allowedMentions: { users: [previous!.userId] },
  });
  await refreshBoard(interaction.client);
}

/**
 * シフト表の日付のボタン。押した人の、その日の希望を入れる・外す。担当を決めるのは主催（管理画面での承認）で、
 * ここでは決まらない。募集していない日・過ぎた日・担当が決まった日は受け付けない。
 */
export async function handleShiftToggleButton(interaction: ButtonInteraction, args: string[]) {
  const [date = ''] = args;
  if (!memberIsStaff(interaction.member)) {
    await interaction.reply({ content: '❌ 希望を出せるのは、スタッフのロールが付いている人だけです。', ephemeral: true });
    return;
  }
  if (!parseDateKey(date) || date < formatDateKey(new Date()) || !shiftStore.isOpen(date)) {
    await interaction.reply({ content: 'ℹ️ この日は、いま希望を募集していません。`/shift board` で新しいシフト表を出してください。', ephemeral: true });
    return;
  }
  const host = shiftHostOn(date);
  if (host) {
    await interaction.reply({
      content: host === interaction.user.id
        ? `ℹ️ ${formatMeetupDate(date)} は、あなたが担当に決まっています。都合が悪くなったら、主催に連絡してください。`
        : `ℹ️ ${formatMeetupDate(date)} は、<@${host}> さんが担当に決まっています。`,
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return;
  }

  shiftStore.toggleWish(date, interaction.user.id);
  shiftStore.rememberName(interaction.user.id, displayNameOf(interaction));
  // 押されたシフト表を、今の希望で描き直す。見出し（募集を出したときの 1 行目）はそのまま残す
  await interaction.update(shiftBoard(new Date(), interaction.message.content.split('\n')[0]));
}
