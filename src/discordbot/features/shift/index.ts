/**
 * スタッフのシフトの機能が外に見せるもの。
 *
 * features/shift の外からは、このファイルだけを import する（.dependency-cruiser.cjs の features-via-index）。
 */

// --- 入口（index.ts）がまとめて登録する、シフトのコマンドとボタン ---

export { shiftFeature } from './feature';

// --- 定期実行（scheduler.ts）と、その時刻（/status） ---

export { triggerShiftOpenNotice, triggerShiftReminder } from './reminders';
export { SHIFT_SCHEDULES } from './schedules';

// --- その日の主催の担当（/create-instance が招待に使う） ---

export { shiftHostOn } from './shift';
