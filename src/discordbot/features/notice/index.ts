/**
 * 予約した告知の機能が外に見せるもの。
 *
 * features/notice の外からは、このファイルだけを import する（.dependency-cruiser.cjs の features-via-index）。
 */

// --- 入口（index.ts）がまとめて登録する、予約した告知のコマンド・ボタン・モーダルと、起動時に始める見回り ---

export { noticeFeature } from './feature';
