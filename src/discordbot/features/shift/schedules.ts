/**
 * シフトの知らせの時刻（cron 式）。scheduler.ts が登録し、/status が次回の時刻を表示する。
 * リマインドは毎日確かめ、その日（前日のリマインドは翌日）に担当がいるときだけ送る。
 */
export const SHIFT_SCHEDULES = [
  {
    label: 'シフトの空きの知らせ',
    expr: process.env.SHIFT_OPEN_CRON ?? '5 12 * * 1',
    description: '直近の開催日に担当が決まっていない日があれば、スタッフに知らせてシフト表を出す',
  },
  {
    label: 'シフトの前日リマインド',
    expr: process.env.SHIFT_EVE_CRON ?? '0 20 * * *',
    description: '翌日に主催の担当がいるときだけ、担当に知らせる',
  },
  {
    label: 'シフトの当日リマインド',
    expr: process.env.SHIFT_DAY_CRON ?? '0 18 * * *',
    description: '当日に主催の担当がいるときだけ、担当に知らせる',
  },
] as const;
