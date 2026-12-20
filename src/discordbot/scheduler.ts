import { Client } from 'discord.js';
import cron from 'node-cron';
import { CRON_SCHEDULES, triggerConfirmMeetup, triggerPreAnnounce } from './features/meetup/index';
import { SHIFT_SCHEDULES, triggerShiftOpenNotice, triggerShiftReminder } from './features/shift/index';

export function setupScheduler(client: Client) {
  cron.schedule(CRON_SCHEDULES[0].expr, async () => {
    await triggerConfirmMeetup(client);
  });

  cron.schedule(CRON_SCHEDULES[1].expr, async () => {
    await triggerPreAnnounce(client);
  });

  // スタッフのシフト: 空いている日の知らせ・前日のリマインド・当日のリマインド
  cron.schedule(SHIFT_SCHEDULES[0].expr, async () => {
    await triggerShiftOpenNotice(client);
  });

  cron.schedule(SHIFT_SCHEDULES[1].expr, async () => {
    await triggerShiftReminder(client, 'eve');
  });

  cron.schedule(SHIFT_SCHEDULES[2].expr, async () => {
    await triggerShiftReminder(client, 'day');
  });
}
