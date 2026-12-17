import type { DatabaseSync } from 'node:sqlite';

const WELCOME =
  'Welcome to **{server}**, {user}! You are member no. {memberCount}. 🎉\n\nGreat to have you here. Please read the rules and have fun!';
const INACTIVE =
  'Hello {user.name}, you have not been active in **{server}** for {idle} days.\n\nIf you want to stay, send a message in one of the rooms or react to one by **{deadline}**. Otherwise I will remove you automatically.';
const INACTIVE_DE =
  'seit {idle} Tagen nicht mehr aktiv.\n\nWenn du bleiben möchtest, schreib bis **{deadline}** eine Nachricht in einen der Räume oder reagiere auf eine. Sonst entferne ich dich automatisch.';
const RULES_DE = 'Schön, dass du da bist. Lies dir bitte die Regeln durch und hab Spaß!';

// Mitgelieferte deutsche Vorlage → englische. Wer sie angepasst hat, behält seinen Text.
const DEFAULTS = new Map<string, string>([
  [`Willkommen in **{server}**, {user}! Du bist Mitglied Nr. {memberCount}. 🎉\n\n${RULES_DE}`, WELCOME],
  [`Willkommen auf **{server}**, {user}! Du bist Mitglied Nr. {memberCount}. 🎉\n\n### Willkommen, {user.name}!\n${RULES_DE}`, WELCOME],
  ['{user.name} ist beigetreten', '{user.name} joined'],
  ['{user.name} ist dem Server beigetreten', '{user.name} joined'],
  ['Mitglied #{memberCount}', 'Member #{memberCount}'],
  ['Hey {user.name}, willkommen in {server}!', 'Hey {user.name}, welcome to {server}!'],
  ['Hey {user.name}, willkommen auf {server}!', 'Hey {user.name}, welcome to {server}!'],
  ['**{user.name}** hat {server} verlassen. 👋', '**{user.name}** left {server}. 👋'],
  ['**{user.name}** hat den Server verlassen. 👋', '**{user.name}** left {server}. 👋'],
  ['GG {user}, du hast **Level {level}** erreicht! 🚀', 'GG {user}, you reached **level {level}**! 🚀'],
  [
    '### Support\nReagiere mit 🎫, um ein Ticket zu öffnen. Das Team meldet sich so schnell wie möglich.',
    '### Support\nReact with 🎫 to open a ticket. The team will get back to you as soon as possible.',
  ],
  [
    'Hallo {user}! Beschreibe dein Anliegen, das Team ist gleich bei dir.\nReagiere mit 🔒 oder schreibe `{prefix}close`, um das Ticket zu schließen.',
    'Hello {user}! Describe your issue, the team will be with you shortly.\nReact with 🔒 or write `{prefix}close` to close the ticket.',
  ],
  [`Hallo {user.name}, du warst in **{server}** ${INACTIVE_DE}`, INACTIVE],
  [`Hallo {user.name}, du warst auf **{server}** ${INACTIVE_DE}`, INACTIVE],
]);

export function migrateToEnglish(db: DatabaseSync): void {
  const update = db.prepare('UPDATE guild_settings SET data = ? WHERE guild_id = ?');
  for (const row of db.prepare('SELECT guild_id, data FROM guild_settings').all() as { guild_id: string; data: string }[]) {
    try {
      const data = JSON.stringify(JSON.parse(row.data, (_key, v: unknown) => (typeof v === 'string' ? (DEFAULTS.get(v) ?? v) : v)));
      if (data !== row.data) update.run(data, row.guild_id);
    } catch {
      /* unlesbare Einstellungen ersetzt der Bot ohnehin durch Standardwerte */
    }
  }
}
