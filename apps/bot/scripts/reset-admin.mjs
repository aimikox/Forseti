// Setzt das Dashboard-Admin-Konto zurück (z. B. wenn Passwort UND 2FA-Gerät UND Backup-Codes verloren sind).
// Danach erscheint im Dashboard wieder die Ersteinrichtung; der neue Einrichtungscode steht im Log.
// Bot-Einstellungen, Level usw. bleiben erhalten.
//
// Docker:  docker compose exec bot node apps/bot/scripts/reset-admin.mjs --yes
// Lokal:   node apps/bot/scripts/reset-admin.mjs --yes
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (!process.argv.includes('--yes')) {
  console.error('Löscht das Admin-Konto, alle Backup-Codes und alle Sitzungen.');
  console.error('Zum Bestätigen mit --yes aufrufen.');
  process.exit(1);
}

const file = join(resolve(process.env.DATA_DIR ?? './data'), 'bot.sqlite');
if (!existsSync(file)) {
  console.error(`Datenbank nicht gefunden: ${file}`);
  process.exit(1);
}

const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('BEGIN');
db.exec('DELETE FROM admin_account');
db.exec('DELETE FROM admin_backup_codes');
db.exec('DELETE FROM sessions');
db.exec('COMMIT');
db.close();

console.log('Admin-Konto zurückgesetzt.');
console.log('Starte den Bot neu (docker compose restart bot) und hole den Einrichtungscode aus dem Log (docker compose logs bot).');
