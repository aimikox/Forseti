import type { RedactResult } from '@forseti/shared';
import type { Bot } from '../../core/bot.js';
import { createLogger } from '../../logger.js';
import { MatrixApiError } from '../../matrix/http.js';
import type { MatrixId } from '../../matrix/types.js';

const log = createLogger('policy');

const MAX_PER_ROOM = 5000;

export interface RedactOptions {
  limitPerRoom?: number;
  // nur in diesem Raum statt im ganzen Space
  roomId?: MatrixId;
  reason?: string;
}

// Löscht die Nachrichten eines Nutzers in allen Räumen eines Space (oder in einem Raum).
// Fehlt in einem Raum das Recht, geht es mit dem nächsten weiter.
export async function redactUser(bot: Bot, guildId: MatrixId, userId: MatrixId, opts: RedactOptions = {}): Promise<RedactResult> {
  const rooms = opts.roomId ? [opts.roomId] : bot.cache.roomsOf(guildId).filter((id) => !bot.rooms.rooms.get(id)?.isSpace);
  const limit = Math.min(opts.limitPerRoom || MAX_PER_ROOM, MAX_PER_ROOM);
  const result: RedactResult = { deleted: 0, rooms: 0, failed: 0 };
  for (const room of rooms) {
    let ids: MatrixId[];
    try {
      ids = await bot.rest.eventsBySender(room, userId, limit);
    } catch (err) {
      log.warn(`Verlauf von ${bot.rooms.name(room)} nicht lesbar:`, (err as Error).message);
      result.failed++;
      continue;
    }
    let deleted = 0;
    for (const id of ids) {
      try {
        await bot.rest.deleteMessage(room, id, opts.reason);
        deleted++;
      } catch (err) {
        if (err instanceof MatrixApiError && err.status === 403) {
          result.failed++;
          break;
        }
      }
    }
    if (deleted) result.rooms++;
    result.deleted += deleted;
  }
  return result;
}
