import { ButtonInteraction, ChatInputCommandInteraction, SlashCommandBuilder } from 'discord.js';
import { requireOperatorRole } from '../../../shared/interaction';
import { formatDateKey, formatMeetupDate, nextDateKeyForMonthDay, parseDateKey } from '../../../shared/meetup-dates';
import { isMeetupDate, memberIsStaff, shiftBoard } from '../shift';
import { shiftStore } from '../store';

const DATE_HINT = '開催日（例: 12/25 または 2026-12-25）';

export const shiftCommand = new SlashCommandBuilder()
  .setName('shift')
  .setDescription('主催のシフト（その開催日に進行を担当するスタッフ）')
  .addSubcommand(sub => sub
    .setName('board')
    .setDescription('シフト表を出します。日付のボタンで、スタッフが自分を入れたり外したりできます'))
  .addSubcommand(sub => sub
    .setName('set')
    .setDescription('その日の担当を決めます（運営だけ。先に入っている人がいれば入れ替えます）')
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

export async function handleShiftCommand(interaction: ChatInputCommandInteraction) {
  const sub = interaction.options.getSubcommand();

  if (sub === 'board') {
    if (!memberIsStaff(interaction.member)) {
      await interaction.reply({ content: '❌ シフト表は、スタッフのロールが付いている人だけが出せます。', ephemeral: true });
      return;
    }
    await interaction.reply(shiftBoard());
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
    const replaced = previous && previous.userId !== user.id ? `（<@${previous.userId}> さんから入れ替え）` : '';
    await interaction.reply({
      content: `✅ ${formatMeetupDate(date)} の主催の担当を <@${user.id}> さんにしました${replaced}。`,
      allowedMentions: { users: [user.id] },
    });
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
}

/** シフト表の日付のボタン。空いていれば自分が入り、自分が入っていれば外れる。ほかの人が入っている日は変えない。 */
export async function handleShiftToggleButton(interaction: ButtonInteraction, args: string[]) {
  const [date = ''] = args;
  if (!memberIsStaff(interaction.member)) {
    await interaction.reply({ content: '❌ シフトに入れるのは、スタッフのロールが付いている人だけです。', ephemeral: true });
    return;
  }
  if (!parseDateKey(date) || date < formatDateKey(new Date())) {
    await interaction.reply({ content: 'ℹ️ この日はもう過ぎています。`/shift board` で新しいシフト表を出してください。', ephemeral: true });
    return;
  }

  const current = shiftStore.get(date);
  if (current && current.userId !== interaction.user.id) {
    await interaction.reply({
      content: `ℹ️ ${formatMeetupDate(date)} は <@${current.userId}> さんが担当です。`
        + '代わるときは、本人に外れてもらうか、運営に `/shift set` で入れ替えてもらってください。',
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (current) {
    shiftStore.clear(date);
  } else {
    shiftStore.set(date, interaction.user.id, interaction.user.id);
  }
  // 押されたシフト表を、今の担当で描き直す
  await interaction.update(shiftBoard());
}
