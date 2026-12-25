import { join } from 'path';
import dotenv from 'dotenv';
dotenv.config();

function intEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export const config = {
  discordToken: process.env.DISCORD_TOKEN || '',
  guildId: process.env.GUILD_ID || '',
  operationsChannelId: process.env.OPERATIONS_CHANNEL_ID || '',
  publicChannelId: process.env.PUBLIC_CHANNEL_ID || '',
  testChannelId: process.env.TEST_CHANNEL_ID || '',
  announceRoleId: process.env.ANNOUNCE_ROLE_ID || '',
  operatorRoleId: process.env.OPERATOR_ROLE_ID || '',
  xAccount: process.env.X_ACCOUNT || '',
  testXAccount: process.env.TEST_X_ACCOUNT || '',
  vrcStateDir: process.env.VRC_STATE_DIR || '',
  /** 週次の開催状態。実行時に書き換わるデータは state/ にまとめる。 */
  storagePath: process.env.STORAGE_PATH || './state/storage.json',
  /**
   * Discord ユーザー → VRChat ユーザーID の対応表。
   * インスタンス情報と同じ VRChat 側の状態なので、既定では VRC_STATE_DIR に置く。
   * 個人に紐づくデータなので Git には載せない。
   */
  vrcLinkStorePath: process.env.VRC_LINK_STORE_PATH
    || join(process.env.VRC_STATE_DIR || './state', 'vrc-links.json'),

  // --- LT (ライトニングトーク) ---
  ltForumChannelId: process.env.LT_FORUM_CHANNEL_ID || '',
  testLtForumChannelId: process.env.TEST_LT_FORUM_CHANNEL_ID || '',
  ltStorePath: process.env.LT_STORE_PATH || './state/lt-store.json',
  ltMaterialsDir: process.env.LT_MATERIALS_DIR || './state/lt-materials',
  /** 集会の開催曜日（0=日 ... 5=金 ... 6=土） */
  meetupWeekday: intEnv('MEETUP_WEEKDAY', 5),
  /** 1回の集会あたりの LT 枠数（原則 1 枠） */
  ltSlotsPerDay: intEnv('LT_SLOTS_PER_DAY', 1),
  /** 日程選択で提示する候補の開催回数 */
  ltDateCandidates: intEnv('LT_DATE_CANDIDATES', 8),
  /**
   * 素材として受け付ける画像 1 枚あたりの上限（MB）。
   * Discord が添付を通した画像は基本的に受けたいので、Nitro Basic / ブーストレベル2 の
   * 添付上限に合わせて 50MB を既定にしている。サーバーの上限に合わせて調整する。
   */
  ltMaxMaterialMb: intEnv('LT_MAX_MATERIAL_MB', 50),
  /**
   * LT 告知でメンションするロール。未設定なら週次告知と同じ ANNOUNCE_ROLE_ID を使う
   * （実運用でも LT の告知は同じ「お知らせping」を飛ばしている）。
   * LT だけ別のロールに向けたい場合にここを設定する。
   */
  ltAnnounceRoleId: process.env.LT_ANNOUNCE_ROLE_ID || '',
  /**
   * VRChat グループ掲示板への LT 告知でメンバー全員に通知を飛ばすか。
   * インスタンス告知（GROUP_POST_SEND_NOTIFICATION）と揃えて既定は true。
   * 掲示板に載るだけでは気づかれないため、通知を飛ばさないと告知の意味が薄い。
   */
  ltGroupPostNotify: boolEnv('LT_GROUP_POST_NOTIFY', true),
  /**
   * 週次フロー（木曜の事前告知・当日の開催告知）に LT 告知を同乗させるか。
   * 普段の運用に合わせて既定は true。告知はポストのボタンから手動でも出せるので、
   * 自動化だけを止めたいときに false にする。
   */
  ltAutoAnnounce: boolEnv('LT_AUTO_ANNOUNCE', true),

  // --- サブアカウントでの入室（別の PC で VRChat を起動する） ---
  /**
   * VRChat を起動する PC の SSH 接続先（`ユーザー名@ホスト`）。
   * 鍵と両方そろっているときだけ、/create-instance の結果に「サブアカウントで入る」ボタンを出す。
   * 接続先では、この鍵を authorized_keys の command= で起動スクリプトに固定しておく
   * （Bot から送るのはインスタンスの location だけで、任意のコマンドは実行させない）。
   */
  vrcLauncherSshTarget: process.env.VRC_LAUNCHER_SSH_TARGET || '',
  /** 上の接続に使う秘密鍵のパス。 */
  vrcLauncherSshKey: process.env.VRC_LAUNCHER_SSH_KEY || '',

  // --- LT の録画（サブアカウントが入っている PC の OBS で録画し、YouTube に非公開でアップする） ---
  /**
   * 録画する PC の SSH 接続先。未設定なら「サブアカウントで入る」と同じ PC。
   * 鍵がそろっているときだけ、/create-instance の結果に「LT録画開始」ボタンを出す。
   */
  ltRecorderSshTarget: process.env.LT_RECORDER_SSH_TARGET || process.env.VRC_LAUNCHER_SSH_TARGET || '',
  /**
   * 上の接続に使う秘密鍵のパス。入室用とは別の鍵にし、接続先の authorized_keys の command= で
   * 録画スクリプト（Request-Recorder.ps1）に固定しておく。
   */
  ltRecorderSshKey: process.env.LT_RECORDER_SSH_KEY || '',

  // --- VRChat イベントカレンダー（開催が決まったら、デスクトップ VM の Chrome で登録フォームを送る） ---
  /** 集会用アカウントでログインした Chrome を置いたデスクトップ VM の SSH 接続先（user@host）。 */
  vrceveSshTarget: process.env.VRCEVE_SSH_TARGET || '',
  /**
   * 上の接続に使う秘密鍵のパス。接続先の authorized_keys の command= で登録スクリプト（request.sh）に固定しておく。
   * 接続先と鍵がそろっているときだけ、開催確認の YES で登録する。
   */
  vrceveSshKey: process.env.VRCEVE_SSH_KEY || '',

  // --- Canva（司会進行スライドの PDF 配布）。認可の設定（CANVA_CLIENT_ID など）は canva/config.ts ---
  /** 司会進行スライドのデザイン ID。Canva の編集 URL /design/<ここ>/edit */
  canvaSlideDesignId: process.env.CANVA_SLIDE_DESIGN_ID || '',
  /**
   * 添付できる PDF の上限（MB）。超えたら投稿せずサイズを知らせる。
   * LT 素材（LT_MAX_MATERIAL_MB）と同じサーバーの添付上限に合わせて 50MB を既定にしている。
   */
  canvaMaxPdfMb: intEnv('CANVA_MAX_PDF_MB', 50),
  /**
   * 開催確認で「開催する」を選んだときに、司会進行スライドを自動投稿するか。
   * 事前告知（木19時）ではなく開催確認（木12時）に寄せているのは、
   * 司会が当日までに中身を確認する時間を取るため。
   */
  canvaAutoPostSlides: boolEnv('CANVA_AUTO_POST_SLIDES', true),
  /**
   * 司会進行スライド動画の 1 ページあたりの表示秒数。
   * VRChat の動画プレイヤーでシークしてページを送る使い方なので、既定は 1 秒。
   */
  slidesVideoSeconds: intEnv('SLIDES_VIDEO_SECONDS', 1),
  /** 司会進行スライド動画の高さ(px)。横幅は PDF の縦横比から決まる。 */
  slidesVideoHeight: intEnv('SLIDES_VIDEO_HEIGHT', 1080),

  // --- PDF をスライドの動画にする（/pdf-slides。誰でも使える）。動画の高さと添付の上限は、司会進行スライドと同じ設定を使う ---
  /** 受け付ける PDF の上限（MB）。 */
  pdfSlidesMaxPdfMb: intEnv('PDF_SLIDES_MAX_PDF_MB', 50),
  /** 受け付ける PDF のページ数の上限。ページの画像を一時ファイルに並べるので、多すぎるとサーバーの空きを使い切る。 */
  pdfSlidesMaxPages: intEnv('PDF_SLIDES_MAX_PAGES', 100),
  /** 変換の中の 1 つの処理（ページ数の確認・画像化・動画化）にかけてよい秒数。超えたら止める。 */
  pdfSlidesTimeoutSeconds: intEnv('PDF_SLIDES_TIMEOUT_SECONDS', 120),

  // --- サーバーのアクティビティ集計 ---
  /** 日別の集計（YYYY-MM-DD.json）とユーザー名の対応表（users.json）の置き場所 */
  activityDir: process.env.ACTIVITY_DIR || './state/activity',
  /**
   * メンバーの参加・退出を数えるか。特権 Intent（Server Members）を使うので、
   * Developer Portal で有効にしてから true にする。有効にしないまま true にすると Bot がログインできない。
   */
  activityMemberEvents: boolEnv('ACTIVITY_MEMBER_EVENTS', false),

  // --- インスタンスの待機列の記録（features/instance/queue-recorder.ts） ---
  /** 1 分ごとの待機列と人数の記録（<作った日>-<インスタンス ID>.jsonl）の置き場所。engineer-meetup-analytics が取り込む */
  queueDir: process.env.QUEUE_DIR || './state/queue',

  // --- スタッフのシフト（その開催日の主催の担当。features/shift/） ---
  /**
   * スタッフのロール。このロールを持つ人がシフトに入れる。スタッフが増えたり減ったりしたら、Discord でロールを付け外しする。
   * 未設定なら、運営ロール（OPERATOR_ROLE_ID）の人をスタッフとして扱う。
   */
  staffRoleId: process.env.STAFF_ROLE_ID || '',
  /** シフトの知らせ（空いている日・担当へのリマインド）を送るチャンネル。未設定なら運営チャンネル。 */
  shiftChannelId: process.env.SHIFT_CHANNEL_ID || '',
  shiftStorePath: process.env.SHIFT_STORE_PATH || './state/shifts.json',
  /** 管理画面で希望を募集するときの、期間の初期値（次の開催日からの開催回数） */
  shiftWeeks: intEnv('SHIFT_WEEKS', 6),
  /** 担当が決まっていないと知らせる範囲（希望を募集している日のうち、直近の何回分か）。0 にすると知らせない */
  shiftOpenNoticeWeeks: intEnv('SHIFT_OPEN_NOTICE_WEEKS', 2),

  // --- 予約した告知（決めた日時に 1 回だけ出す告知。features/notice/） ---
  noticeStorePath: process.env.NOTICE_STORE_PATH || './state/notices.json',
  /** 告知に添付する画像の置き場所（<告知の ID>.<拡張子>） */
  noticeImagesDir: process.env.NOTICE_IMAGES_DIR || './state/notice-images',

  // --- 運営の管理画面（Web。shared/admin-web.ts。告知の予約とシフトの画面を持つ） ---
  /**
   * 管理画面を待ち受けるポート。0（未設定）なら起動しない。127.0.0.1 だけに待ち受け、
   * 外へは `tailscale serve` で tailnet の中だけに出す。前の名前（NOTICE_WEB_*）でも読む。
   */
  adminWebPort: intEnv('ADMIN_WEB_PORT', intEnv('NOTICE_WEB_PORT', 0)),
  /** 管理画面を使ってよい人の、tailnet のログイン名（カンマ区切り）。空なら管理画面は起動しない。 */
  adminWebAllowedLogins: process.env.ADMIN_WEB_ALLOWED_LOGINS || process.env.NOTICE_WEB_ALLOWED_LOGINS || '',
  /** 管理画面の URL。/notice list で案内する。 */
  adminWebUrl: process.env.ADMIN_WEB_URL || process.env.NOTICE_WEB_URL || '',
};

export function ltForumChannelId(isProd: boolean): string {
  return isProd ? config.ltForumChannelId : config.testLtForumChannelId;
}

/** LT 告知でメンションするロール。専用の指定が無ければ週次告知と同じロールに送る。 */
export function ltAnnounceRoleId(): string {
  return config.ltAnnounceRoleId || config.announceRoleId;
}
