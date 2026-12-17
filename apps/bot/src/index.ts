import { loadConfig } from './config.js';
import { Bot } from './core/bot.js';
import { Database } from './db/database.js';
import { Repos } from './db/repos.js';
import { createLogger, setLogLevel } from './logger.js';
import { createAutomodModule } from './modules/automod.js';
import { createCustomCommandsModule } from './modules/customcommands.js';
import { createGeneralModule } from './modules/general.js';
import { createGiveawaysModule, GiveawayService } from './modules/giveaways.js';
import { createGuardModule, GuardService } from './modules/guard/index.js';
import { createInactivityModule, InactivityService } from './modules/inactivity.js';
import { createLevelingModule } from './modules/leveling.js';
import { createMessagesModule } from './modules/messages.js';
import { createModerationModule, ModerationService } from './modules/moderation.js';
import { createPolicyModule, PolicyService } from './modules/policy/index.js';
import { createPollsModule, PollService } from './modules/polls.js';
import { createRemindersModule } from './modules/reminders.js';
import { createRoomsModule } from './modules/rooms.js';
import { createStarboardModule } from './modules/starboard.js';
import { createTicketsModule, TicketService } from './modules/tickets.js';
import { createUpdatesModule } from './modules/updates.js';
import { createWelcomeModule } from './modules/welcome.js';
import { UploadStore } from './modules/welcomecard.js';
import { startWebServer } from './web/server.js';

const log = createLogger('main');

async function main(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);
  log.info(`Forseti ${config.version} startet …`);

  const db = new Database(config.dataDir);
  const repos = new Repos(db);
  const bot = new Bot(config, repos);

  const moderation = new ModerationService(bot);
  const services = {
    moderation,
    inactivity: new InactivityService(bot, moderation),
    tickets: new TicketService(bot),
    polls: new PollService(bot),
    giveaways: new GiveawayService(bot),
    uploads: new UploadStore(config.dataDir),
    guard: new GuardService(bot),
    policy: new PolicyService(bot, moderation),
  };

  bot
    // Zuerst, damit gesperrte Konten gebannt werden, bevor andere Module sie begrüßen
    .use(createPolicyModule(bot, services.policy, services.moderation))
    .use(createAutomodModule(bot, services.moderation))
    .use(createGeneralModule(bot))
    .use(createModerationModule(bot, services.moderation))
    .use(createRoomsModule(bot))
    .use(createWelcomeModule(bot, services.uploads))
    .use(createLevelingModule(bot))
    .use(createTicketsModule(bot, services.tickets))
    .use(createStarboardModule(bot))
    .use(createPollsModule(bot, services.polls))
    .use(createGiveawaysModule(bot, services.giveaways))
    .use(createRemindersModule(bot))
    .use(createCustomCommandsModule(bot))
    .use(createMessagesModule(bot))
    .use(createInactivityModule(bot, services.inactivity))
    .use(createGuardModule(services.guard))
    .use(createUpdatesModule(bot));

  // Dashboard zuerst starten, damit es auch erreichbar ist, wenn der Homeserver gerade nicht antwortet.
  const web = await startWebServer(bot, services);
  bot.start().catch((err) => log.error('Bot-Start fehlgeschlagen:', err));

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} empfangen, fahre herunter …`);
    bot.stop();
    services.guard.stop();
    services.inactivity.stop();
    await web.close().catch(() => undefined);
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

process.on('unhandledRejection', (err) => log.error('Unbehandelter Fehler:', err));

main().catch((err) => {
  log.error('Start fehlgeschlagen:', err);
  process.exit(1);
});
