import type { Bot } from '../core/bot.js';
import { imageUrl, renderTemplate, renderText, type TemplateVars } from '../core/format.js';
import type { BotModule } from '../core/types.js';
import { createLogger } from '../logger.js';
import type { ApiUser, CreateMessageBody, FileUpload } from '../matrix/types.js';
import { renderWelcomeCard, type UploadStore } from './welcomecard.js';

const log = createLogger('welcome');

type UserLike = Pick<ApiUser, 'id' | 'username'> & Partial<ApiUser>;

export function userVars(bot: Bot, guildId: string, user: UserLike): TemplateVars {
  const guild = bot.cache.guilds.get(guildId);
  return {
    user: `<@${user.id}>`,
    'user.mention': `<@${user.id}>`,
    'user.name': user.global_name || user.username || bot.displayName(user.id),
    'user.username': user.username,
    'user.id': user.id,
    'user.avatar': bot.cdn.avatar(user.id, user.avatar) ?? '',
    server: guild?.name ?? '',
    'server.id': guildId,
    'server.icon': bot.cdn.guildIcon(guildId, guild?.icon) ?? '',
    memberCount: guild?.memberCount ?? '',
  };
}

// Rendert die Willkommenskarte als PNG (oder null, wenn deaktiviert / Canvas fehlt).
export async function welcomeCardFor(bot: Bot, uploads: UploadStore, guildId: string, user: UserLike): Promise<Buffer | null> {
  const cfg = bot.settings(guildId).welcome.card;
  if (!cfg.enabled) return null;
  const vars = userVars(bot, guildId, user);
  const name = String(vars['user.name']);
  const cardVars: TemplateVars = { ...vars, user: name, 'user.mention': `@${name}` };
  return renderWelcomeCard(
    cfg,
    {
      username: name,
      avatar: await bot.avatarImage(user.avatar, 512),
      title: renderTemplate(cfg.title, cardVars).trim(),
      subtitle: renderTemplate(cfg.subtitle, cardVars).trim(),
    },
    uploads,
  ).catch((err) => {
    log.warn('Willkommenskarte konnte nicht gerendert werden:', err);
    return null;
  });
}

export async function buildWelcomeMessage(
  bot: Bot,
  uploads: UploadStore,
  guildId: string,
  user: UserLike,
  prefix = '',
): Promise<{ body: CreateMessageBody; files: FileUpload[] }> {
  const cfg = bot.settings(guildId).welcome;
  const vars = userVars(bot, guildId, user);
  const text = `${prefix}${renderText(cfg.message, vars)}`.trim();
  const body: CreateMessageBody = {
    content: text || undefined,
    image: imageUrl(cfg.imageUrl, vars),
    msgtype: 'm.text',
    allowed_mentions: { users: [user.id] },
  };
  const files: FileUpload[] = [];
  const card = await welcomeCardFor(bot, uploads, guildId, user);
  if (card) files.push({ name: 'welcome.png', data: card, contentType: 'image/png' });
  return { body, files };
}

export function createWelcomeModule(bot: Bot, uploads: UploadStore): BotModule {
  return {
    name: 'welcome',

    async onMemberAdd(e) {
      const cfg = bot.settings(e.guild_id).welcome;
      if (!cfg.enabled || e.user.bot) return;

      if (cfg.channelId) {
        const { body, files } = await buildWelcomeMessage(bot, uploads, e.guild_id, e.user);
        if (body.content || body.image || files.length) await bot.send(cfg.channelId, body, files);
      }
      if (cfg.inviteRoomIds.length)
        await bot.roomAdmin.invite(cfg.inviteRoomIds, e.user.id, `Welcome to ${bot.cache.guilds.get(e.guild_id)?.name ?? ''}`.trim());

      if (cfg.dmEnabled && cfg.dmMessage.trim()) {
        await bot.sendDm(e.user.id, renderText(cfg.dmMessage, userVars(bot, e.guild_id, e.user)));
      }
    },

    async onMemberRemove(e) {
      const cfg = bot.settings(e.guild_id).welcome;
      if (!cfg.enabled || !cfg.goodbyeEnabled || !cfg.goodbyeChannelId) return;
      const cached = bot.cache.users.get(e.user.id);
      const vars = userVars(bot, e.guild_id, {
        id: e.user.id,
        username: e.user.username ?? cached?.username ?? bot.displayName(e.user.id),
        global_name: cached?.displayName,
        avatar: e.user.avatar ?? cached?.avatar,
      });
      const text = renderText(cfg.goodbyeMessage, vars).trim();
      if (!text) return;
      await bot.send(cfg.goodbyeChannelId, { content: text, allowed_mentions: { parse: [] } });
    },
  };
}
