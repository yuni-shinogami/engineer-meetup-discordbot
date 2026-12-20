import {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import type { AdminWebHandler } from './shared/admin-web';

/**
 * customId のルーティング。
 *
 * 形式は `namespace:action[:arg...]`（例: `lt:date:1234567890`）。
 * 先頭2セグメントをハンドラのキーとし、残りを引数として渡す。
 * `confirm_meetup_yes` のようなコロンを含まない旧 ID は、文字列全体をキーとして扱うため
 * 既に Discord 上に投稿済みのボタンもそのまま動作する。
 */
export interface ParsedCustomId {
  key: string;
  args: string[];
}

export function parseCustomId(customId: string): ParsedCustomId {
  const parts = customId.split(':');
  if (parts.length < 2) return { key: customId, args: [] };
  return { key: parts.slice(0, 2).join(':'), args: parts.slice(2) };
}

/**
 * ハンドラのキーと引数から customId を組み立てる（Discord の上限は 100 文字）。
 *
 * parseCustomId で元に戻らない組み合わせは、押したときに別のハンドラへ届いてしまうので弾く。
 * 元に戻るのは「キーが namespace:action でコロンを 1 つだけ含み、引数がコロンを含まない」か
 * 「コロンを含まない旧形式のキーで、引数がない」ときに限る（verify/lean/CustomId.lean で証明）。
 */
export function buildCustomId(key: string, ...args: string[]): string {
  const customId = [key, ...args].join(':');
  if (customId.length > 100) {
    throw new Error(`customId が 100 文字を超えています: ${customId}`);
  }
  const parsed = parseCustomId(customId);
  if (parsed.key !== key || parsed.args.length !== args.length || parsed.args.some((arg, i) => arg !== args[i])) {
    throw new Error(`customId を分解すると元のキーと引数に戻りません（キーは namespace:action、引数にコロンは使えません）: ${customId}`);
  }
  return customId;
}

export type InteractionHandler<T> = (interaction: T, args: string[]) => Promise<void>;

const buttonHandlers = new Map<string, InteractionHandler<ButtonInteraction>>();
const modalHandlers = new Map<string, InteractionHandler<ModalSubmitInteraction>>();
const selectHandlers = new Map<string, InteractionHandler<StringSelectMenuInteraction>>();

function register<T>(
  registry: Map<string, InteractionHandler<T>>,
  key: string,
  handler: InteractionHandler<T>,
): void {
  if (registry.has(key)) throw new Error(`ハンドラのキーが重複しています: ${key}`);
  registry.set(key, handler);
}

export const registerButtonHandler = (key: string, handler: InteractionHandler<ButtonInteraction>) =>
  register(buttonHandlers, key, handler);
export const registerModalHandler = (key: string, handler: InteractionHandler<ModalSubmitInteraction>) =>
  register(modalHandlers, key, handler);
export const registerSelectHandler = (key: string, handler: InteractionHandler<StringSelectMenuInteraction>) =>
  register(selectHandlers, key, handler);

async function dispatch<T extends { customId: string }>(
  registry: Map<string, InteractionHandler<T>>,
  interaction: T,
): Promise<boolean> {
  const { key, args } = parseCustomId(interaction.customId);
  const handler = registry.get(key);
  if (!handler) return false;
  await handler(interaction, args);
  return true;
}

export const dispatchButton = (interaction: ButtonInteraction) => dispatch(buttonHandlers, interaction);
export const dispatchModal = (interaction: ModalSubmitInteraction) => dispatch(modalHandlers, interaction);
export const dispatchSelect = (interaction: StringSelectMenuInteraction) => dispatch(selectHandlers, interaction);

/** スラッシュコマンド 1 つ分。definition は SlashCommandBuilder（Discord に登録する定義）。 */
export interface SlashCommand {
  definition: { name: string; toJSON(): unknown };
  handle: (interaction: ChatInputCommandInteraction) => Promise<void>;
}

/**
 * 機能（features/<機能>/）が入口に渡す一覧。
 * 機能のコマンドやボタンを足すときはここに並べるだけで、入口（index.ts）は直さない。
 * ボタン・モーダル・セレクトのキーは customId の先頭（parseCustomId の key）。
 */
export interface BotFeature {
  commands?: SlashCommand[];
  buttons?: Record<string, InteractionHandler<ButtonInteraction>>;
  modals?: Record<string, InteractionHandler<ModalSubmitInteraction>>;
  selects?: Record<string, InteractionHandler<StringSelectMenuInteraction>>;
  /** 運営の管理画面（Web）に出す、この機能の画面と API（shared/admin-web.ts）。 */
  web?: AdminWebHandler;
  /** 起動して Discord につながったときに一度だけ呼ぶ処理。 */
  onReady?: (client: Client<true>) => Promise<void>;
}

const commandHandlers = new Map<string, SlashCommand['handle']>();

/** 機能のコマンドとボタン・モーダル・セレクトを登録する。起動時に機能ごとに一度だけ呼ぶ。 */
export function registerFeature(feature: BotFeature): void {
  for (const command of feature.commands ?? []) {
    const { name } = command.definition;
    if (commandHandlers.has(name)) throw new Error(`スラッシュコマンドが重複しています: ${name}`);
    commandHandlers.set(name, command.handle);
  }
  for (const [key, handler] of Object.entries(feature.buttons ?? {})) registerButtonHandler(key, handler);
  for (const [key, handler] of Object.entries(feature.modals ?? {})) registerModalHandler(key, handler);
  for (const [key, handler] of Object.entries(feature.selects ?? {})) registerSelectHandler(key, handler);
}

/** 機能が登録したスラッシュコマンドなら実行して true。どの機能のものでもなければ false。 */
export async function dispatchCommand(interaction: ChatInputCommandInteraction): Promise<boolean> {
  const handle = commandHandlers.get(interaction.commandName);
  if (!handle) return false;
  await handle(interaction);
  return true;
}

/** テスト用。登録済みハンドラを全て消す。 */
export function clearHandlers(): void {
  buttonHandlers.clear();
  modalHandlers.clear();
  selectHandlers.clear();
  commandHandlers.clear();
}
