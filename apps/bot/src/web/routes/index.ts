import type { FastifyInstance } from 'fastify';
import type { Bot } from '../../core/bot.js';
import { registerCommunityRoutes } from './community.js';
import { createRouteContext, type Services } from './context.js';
import { registerCoreRoutes } from './core.js';
import { registerModerationRoutes } from './moderation.js';
import { registerRoomsRoutes } from './rooms.js';

export type { Services } from './context.js';

export async function registerApiRoutes(app: FastifyInstance, bot: Bot, s: Services): Promise<void> {
  const ctx = createRouteContext(app, bot, s);
  registerCoreRoutes(ctx);
  registerRoomsRoutes(ctx);
  registerCommunityRoutes(ctx);
  registerModerationRoutes(ctx);
}
