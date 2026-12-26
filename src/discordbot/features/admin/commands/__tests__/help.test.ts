import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../config', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../config')>();
  return { ...actual, config: { ...actual.config, operatorRoleId: 'operator-role' } };
});

import { handleHelpCommand, helpText } from '../help';
import { activityFeature } from '../../../activity/index';
import { ltFeature } from '../../../lt/index';
import { calendarFeature } from '../../../calendar/index';
import { slidesFeature } from '../../../slides/index';
import { meetupFeature } from '../../../meetup/index';
import { instanceFeature } from '../../../instance/index';
import { shiftFeature } from '../../../shift/index';
import { noticeFeature } from '../../../notice/index';
import { adminFeature } from '../../feature';
import type { ChatInputCommandInteraction } from 'discord.js';

// 入口（index.ts）の FEATURES と同じ一覧
const FEATURES = [activityFeature, ltFeature, calendarFeature, slidesFeature, meetupFeature, instanceFeature, shiftFeature, noticeFeature, adminFeature];

function makeInteraction(memberRoles: string[]) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const interaction = { member: { roles: memberRoles }, reply };
  return interaction as unknown as ChatInputCommandInteraction & { reply: typeof reply };
}

describe('helpText', () => {
  it('運営向けの説明には、登録しているコマンドが全部載っている', () => {
    const text = helpText(true);
    const names = FEATURES.flatMap(feature => (feature.commands ?? []).map(command => command.definition.name));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(text, `/${name} が /help に載っていません`).toContain(`\`/${name}`);
    }
  });

  it('開催日に手で実行するコマンドを、その他の一覧より前に出す', () => {
    const text = helpText(true);
    const createInstance = text.indexOf('/create-instance production:True');
    const postAnnouncement = text.indexOf('/post-announcement production:True');
    const others = text.indexOf('その他のコマンド');
    expect(createInstance).toBeGreaterThan(-1);
    expect(postAnnouncement).toBeGreaterThan(createInstance);
    expect(others).toBeGreaterThan(postAnnouncement);
  });

  it('Discord のメッセージの上限（2000 文字）に収まる', () => {
    expect(helpText(true).length).toBeLessThanOrEqual(2000);
    expect(helpText(false).length).toBeLessThanOrEqual(2000);
  });

  it('運営ロールがない人には、誰でも使えるコマンドだけを出す', () => {
    const text = helpText(false);
    expect(text).toContain('`/lt-apply`');
    expect(text).toContain('`/pdf-slides`');
    expect(text).not.toContain('/create-instance');
    expect(text).not.toContain('/post-announcement');
  });
});

describe('handleHelpCommand', () => {
  it('運営ロールがあれば、運営向けの説明を自分だけに見える形で返す', async () => {
    const interaction = makeInteraction(['operator-role']);
    await handleHelpCommand(interaction);
    expect(interaction.reply).toHaveBeenCalledWith({ content: helpText(true), ephemeral: true });
  });

  it('運営ロールがなくても断らずに、誰でも使えるコマンドを返す', async () => {
    const interaction = makeInteraction([]);
    await handleHelpCommand(interaction);
    expect(interaction.reply).toHaveBeenCalledWith({ content: helpText(false), ephemeral: true });
  });
});
