import fs from 'fs';
import path from 'path';
import { config } from './config';
import type { MeetupEventRef } from '../vrchat/groupEvent';

/**
 * 告知に使う値（事前告知のツイート・その URL・招待 URL）。テストモードの /pre-announce・/create-instance・
 * /post-announcement は別の組（StorageData.test）を使うので、テストで本番の告知を上書きしない。
 */
export interface AnnouncementState {
  lastTweetId: string | null;
  preAnnouncePostUrl: string | null;
  lastInviteUrl: string | null;
}

interface StorageData extends AnnouncementState {
  isScheduled: boolean;
  /** テストモードの告知に使う値。本番の値はトップレベルに置いたまま（既存の storage.json をそのまま読めるように）。 */
  test: AnnouncementState;
  /** 今週の開催確認に YES/NO のどちらかが回答されたか。木曜19時に未回答をリマインドするのに使う。 */
  confirmAnswered: boolean;
  /** 事前告知の時刻を開催未定のまま過ぎたか。後から YES が押されたら投稿を促すのに使う。 */
  preAnnounceMissed: boolean;
  /** 今週の集会を VRChat イベントカレンダーに登録したときの編集用 URL。取りやめたら削除するのに使う。 */
  vrceveEditUrl: string | null;
  /** 今週の集会を VRChat のグループのイベントに作ったときの控え。取りやめたら削除するのに使う。 */
  vrcEvent: MeetupEventRef | null;
  /** 今週の集会の Discord のイベントの ID。取りやめたら削除するのに使う。 */
  discordEventId: string | null;
  /** 最新の本番の開催確認のメッセージ ID。これ以外の開催確認のボタンは古いものとして受け付けない。 */
  confirmMessageId: string | null;
  /** 定期の開催確認を送った日（'YYYY-MM-DD'）。同じ日に 2 回送らないのに使う。 */
  confirmSentOn: string | null;
  /** 司会進行スライドを配った開催確認のメッセージ ID。同じ開催確認で 2 回配らないのに使う。 */
  slidesPostedFor: string | null;
}

const emptyAnnouncement = (): AnnouncementState => ({
  lastTweetId: null,
  preAnnouncePostUrl: null,
  lastInviteUrl: null,
});

const defaultData: Omit<StorageData, 'test'> = {
  isScheduled: false,
  ...emptyAnnouncement(),
  confirmAnswered: false,
  preAnnounceMissed: false,
  vrceveEditUrl: null,
  vrcEvent: null,
  discordEventId: null,
  confirmMessageId: null,
  confirmSentOn: null,
  slidesPostedFor: null,
};

export class Storage {
  private data: StorageData;

  constructor() {
    this.data = this.load();
  }

  private load(): StorageData {
    if (fs.existsSync(config.storagePath)) {
      try {
        const content = fs.readFileSync(config.storagePath, 'utf-8');
        const parsed = JSON.parse(content) as Partial<StorageData>;
        return { ...defaultData, ...parsed, test: { ...emptyAnnouncement(), ...parsed.test } };
      } catch (e) {
        console.error('Failed to load storage:', e);
      }
    }
    return { ...defaultData, test: emptyAnnouncement() };
  }

  private save(): void {
    // 既定の保存先が state/ 配下なので、初回起動時にディレクトリが無いことがある
    const dir = path.dirname(config.storagePath);
    if (dir && dir !== '.' && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(config.storagePath, JSON.stringify(this.data, null, 2));
  }

  get isScheduled(): boolean {
    return this.data.isScheduled;
  }

  set isScheduled(value: boolean) {
    this.data.isScheduled = value;
    this.save();
  }

  get lastTweetId(): string | null {
    return this.data.lastTweetId;
  }

  set lastTweetId(value: string | null) {
    this.data.lastTweetId = value;
    this.save();
  }

  get preAnnouncePostUrl(): string | null {
    return this.data.preAnnouncePostUrl;
  }

  set preAnnouncePostUrl(value: string | null) {
    this.data.preAnnouncePostUrl = value;
    this.save();
  }

  get lastInviteUrl(): string | null {
    return this.data.lastInviteUrl;
  }

  set lastInviteUrl(value: string | null) {
    this.data.lastInviteUrl = value;
    this.save();
  }

  /** 本番かテストかに応じた告知の値。書き込むと保存する。 */
  announcement(isProd: boolean): AnnouncementState {
    const target: AnnouncementState = isProd ? this.data : this.data.test;
    const save = () => this.save();
    return {
      get lastTweetId() { return target.lastTweetId; },
      set lastTweetId(value) { target.lastTweetId = value; save(); },
      get preAnnouncePostUrl() { return target.preAnnouncePostUrl; },
      set preAnnouncePostUrl(value) { target.preAnnouncePostUrl = value; save(); },
      get lastInviteUrl() { return target.lastInviteUrl; },
      set lastInviteUrl(value) { target.lastInviteUrl = value; save(); },
    };
  }

  get confirmAnswered(): boolean {
    return this.data.confirmAnswered;
  }

  set confirmAnswered(value: boolean) {
    this.data.confirmAnswered = value;
    this.save();
  }

  get preAnnounceMissed(): boolean {
    return this.data.preAnnounceMissed;
  }

  set preAnnounceMissed(value: boolean) {
    this.data.preAnnounceMissed = value;
    this.save();
  }

  get vrceveEditUrl(): string | null {
    return this.data.vrceveEditUrl;
  }

  set vrceveEditUrl(value: string | null) {
    this.data.vrceveEditUrl = value;
    this.save();
  }

  get vrcEvent(): MeetupEventRef | null {
    return this.data.vrcEvent;
  }

  set vrcEvent(value: MeetupEventRef | null) {
    this.data.vrcEvent = value;
    this.save();
  }

  get discordEventId(): string | null {
    return this.data.discordEventId;
  }

  set discordEventId(value: string | null) {
    this.data.discordEventId = value;
    this.save();
  }

  get confirmMessageId(): string | null {
    return this.data.confirmMessageId;
  }

  set confirmMessageId(value: string | null) {
    this.data.confirmMessageId = value;
    this.save();
  }

  get confirmSentOn(): string | null {
    return this.data.confirmSentOn;
  }

  set confirmSentOn(value: string | null) {
    this.data.confirmSentOn = value;
    this.save();
  }

  get slidesPostedFor(): string | null {
    return this.data.slidesPostedFor;
  }

  set slidesPostedFor(value: string | null) {
    this.data.slidesPostedFor = value;
    this.save();
  }
}

export const storage = new Storage();
