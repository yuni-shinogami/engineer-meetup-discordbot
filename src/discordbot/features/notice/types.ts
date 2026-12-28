/** 告知の出し先。 */
export const NOTICE_TARGETS = ['x', 'discord', 'vrchat'] as const;
export type NoticeTarget = (typeof NOTICE_TARGETS)[number];

export const NOTICE_TARGET_LABELS: Record<NoticeTarget, string> = {
  x: 'X',
  discord: 'Discord のお知らせ',
  vrchat: 'VRChat グループ',
};

/**
 * 予約した告知の状態。
 * draft=下書き（まだ予約していない。日時や出し先が決まっていなくてもよい） / scheduled=予約中（出し先ごとに日時を分けたときは、最後の出し先に出すまで） / posting=投稿の途中 / done=すべての出し先に出した / failed=出せなかった出し先がある /
 * missed=時刻を大きく過ぎたので出さなかった / cancelled=取り消した
 */
export type NoticeStatus = 'draft' | 'scheduled' | 'posting' | 'done' | 'failed' | 'missed' | 'cancelled';

export const NOTICE_STATUS_LABELS: Record<NoticeStatus, string> = {
  draft: '📝 下書き',
  scheduled: '🕒 予約中',
  posting: '⏳ 投稿の途中',
  done: '✅ 投稿済み',
  failed: '⚠️ 出せなかった出し先があります',
  missed: '⏰ 時刻を過ぎたので出していません',
  cancelled: '🗑️ 取り消し済み',
};

/** 出し先 1 つ分の結果。ref は投稿の URL や ID で、入っていればその出し先にはもう出さない。 */
export interface NoticeResult {
  ref: string | null;
  postedAt: string | null;
  error: string | null;
}

/** 日時を指定して 1 回だけ出す告知。 */
export interface Notice {
  id: string;
  /** 本番に出すか。false ならテスト用のアカウント・チャンネル・グループに出す */
  isProd: boolean;
  /** 出す日時（ISO 形式）。出し先ごとに分けたときは、いちばん早い日時。下書きでは、まだ決めていなければ null */
  at: string | null;
  /** at と違う日時に出す出し先と、その日時（ISO 形式）。ここに無い出し先は at に出す */
  atByTarget?: Partial<Record<NoticeTarget, string>>;
  /** 本文。Discord に出す。X 用・VRChat グループ用の本文が無ければ、そこにも出す */
  text: string;
  /** X 用の本文。X は文字数の上限が短いので、分けて書けるようにしている */
  xText: string | null;
  /** VRChat グループ用の本文。出し先ごとに文面を変えたいときに書く。無ければ本文を使う */
  vrchatText: string | null;
  /** VRChat グループの掲示板のタイトル。無ければ、VRChat グループに出す本文の 1 行目を使う */
  vrchatTitle: string | null;
  targets: NoticeTarget[];
  /** Discord でお知らせのロールにメンションするか */
  mention: boolean;
  /** VRChat グループのメンバーに通知を飛ばすか */
  vrchatNotify: boolean;
  /** 添付する画像（X と Discord に付ける）。無ければ文面だけ */
  imagePath: string | null;
  createdBy: string;
  createdAt: string;
  /** 登録したチャンネル。結果はここに知らせる */
  channelId: string;
  status: NoticeStatus;
  results: Partial<Record<NoticeTarget, NoticeResult>>;
}

export type NoticeInput = Omit<Notice, 'id' | 'createdAt' | 'status' | 'results'>;
