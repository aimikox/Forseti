export const deServer: Record<string, string> = {
  // Anmeldung & Konto
  'Too many failed attempts. Please wait {1} minute(s).': 'Zu viele Fehlversuche. Bitte warte {1} Minute(n).',
  'Too many wrong codes. Two-factor sign-in is locked for 15 minutes.':
    'Zu viele falsche Codes. Die 2FA-Anmeldung ist für 15 Minuten gesperrt.',
  'The admin account has already been set up.': 'Das Admin-Konto ist bereits eingerichtet.',
  'Wrong setup code. You can find it in the container log (docker compose logs bot).':
    'Einrichtungscode falsch. Du findest ihn im Container-Log (docker compose logs bot).',
  'The setup has expired. Please start again.': 'Die Einrichtung ist abgelaufen. Bitte starte neu.',
  "The code from the authenticator app is wrong. Also check your device's clock.":
    'Der Code aus der Authenticator-App stimmt nicht. Prüfe auch die Uhrzeit des Geräts.',
  'There is no admin account yet. Please set one up first.': 'Es gibt noch kein Admin-Konto. Bitte zuerst einrichten.',
  'Wrong username or password.': 'Benutzername oder Passwort falsch.',
  'The sign-in has expired. Please enter your password again.': 'Die Anmeldung ist abgelaufen. Bitte gib dein Passwort erneut ein.',
  'Invalid code.': 'Code ungültig.',
  'Current password is wrong.': 'Aktuelles Passwort falsch.',
  'Invalid 2FA code.': '2FA-Code ungültig.',
  'Wrong password.': 'Passwort falsch.',
  'Expired. Please start again.': 'Abgelaufen. Bitte neu starten.',
  'The code from the new app is wrong.': 'Der Code aus der neuen App stimmt nicht.',
  'Username: 3–32 characters, only letters, numbers, dot, underscore and hyphen.':
    'Benutzername: 3–32 Zeichen, nur Buchstaben, Zahlen, Punkt, Unterstrich und Bindestrich.',
  'The password must be at least {1} characters long.': 'Das Passwort muss mindestens {1} Zeichen lang sein.',
  'The password is too long.': 'Das Passwort ist zu lang.',
  'The password must not contain the username.': 'Das Passwort darf den Benutzernamen nicht enthalten.',
  'The password is too simple.': 'Das Passwort ist zu einfach.',
  'Not signed in.': 'Nicht angemeldet.',
  'CSRF check failed.': 'CSRF-Prüfung fehlgeschlagen.',

  // Allgemeine API-Fehler
  'Internal error.': 'Interner Fehler.',
  'Not found.': 'Nicht gefunden.',
  'Invalid input:': 'Ungültige Eingabe:',
  Value: 'Wert',
  'Invalid ID.': 'Ungültige ID.',
  'Invalid user ID.': 'Ungültige Nutzer-ID.',
  'Unknown section.': 'Unbekannter Bereich.',
  'No room configured.': 'Kein Raum eingestellt.',
  'The bot is not connected.': 'Bot ist nicht verbunden.',
  'Action failed.': 'Aktion fehlgeschlagen.',
  'A check is already running.': 'Es läuft gerade schon eine Prüfung.',
  'The advance warning must be shorter than the limit': 'Die Vorwarnzeit muss kürzer sein als die Frist',
  'Please enter a warning text': 'Bitte einen Text für die Warnung eingeben',
  'The history of {1} is not fully readable': 'Verlauf von {1} ist nicht vollständig lesbar',

  // '… not found.'
  '{1} not found.': '{1} nicht gefunden.',
  Image: 'Bild',
  Member: 'Mitglied',
  Panel: 'Panel',
  Ticket: 'Ticket',
  Poll: 'Umfrage',
  Giveaway: 'Gewinnspiel',
  Reminder: 'Erinnerung',
  Command: 'Befehl',
  Entry: 'Eintrag',

  // Bilder
  'Image processing is not available.': 'Bildverarbeitung ist nicht verfügbar.',
  'Image processing is not available on this system.': 'Bildverarbeitung ist auf diesem System nicht verfügbar.',
  'Please send a PNG, JPEG or WebP image.': 'Bitte ein PNG-, JPEG- oder WebP-Bild senden.',
  'Only PNG, JPEG or WebP are allowed.': 'Nur PNG, JPEG oder WebP sind erlaubt.',
  'The image is too large (max. 4096 × 4096 pixels).': 'Das Bild ist zu groß (maximal 4096 × 4096 Pixel).',
  'The image could not be read.': 'Das Bild konnte nicht gelesen werden.',

  // Module
  'No panel room configured.': 'Kein Panel-Raum eingestellt.',
  'The ticket system is disabled.': 'Das Ticket-System ist deaktiviert.',
  'You already have an open ticket.': 'Du hast bereits ein offenes Ticket.',
  'The poll has already ended.': 'Die Umfrage ist bereits beendet.',
  'Already ended.': 'Bereits beendet.',
  'The giveaway is still running.': 'Das Gewinnspiel läuft noch.',
  '“{1}” is already a built-in command.': '„{1}“ ist bereits ein eingebauter Befehl.',
  '“{1}” is already used by “{2}”.': '„{1}“ wird schon von „{2}“ verwendet.',
  'A template “{1}” already exists.': 'Eine Vorlage „{1}“ gibt es schon.',
  'The message is empty.': 'Die Nachricht ist leer.',
  "This message wasn't sent by the bot and can't be edited.": 'Diese Nachricht stammt nicht vom Bot und kann nicht bearbeitet werden.',
  Template: 'Vorlage',
  'Please enter a name.': 'Bitte einen Namen angeben.',

  // Eigene Validierungsmeldungen (Schemas)
  'Only letters, numbers, _ and -': 'Nur Buchstaben, Zahlen, _ und -',
  'Invalid ID': 'Ungültige ID',
  'The prefix must not contain spaces': 'Das Präfix darf keine Leerzeichen enthalten',
  'Invalid file name': 'Ungültiger Dateiname',

  // Befehlsliste: Kategorien
  General: 'Allgemein',
  Giveaways: 'Gewinnspiele',
  Levels: 'Level',
  Moderation: 'Moderation',
  Polls: 'Umfragen',
  Tools: 'Werkzeuge',
  Tickets: 'Tickets',

  // Befehlsliste: Beschreibungen
  'Shows all available commands.': 'Zeigt alle verfügbaren Befehle.',
  'Checks whether the bot responds.': 'Prüft, ob der Bot reagiert.',
  "Shows a member's avatar.": 'Zeigt den Avatar eines Mitglieds.',
  'Starts a giveaway.': 'Startet ein Gewinnspiel.',
  'Ends a giveaway immediately.': 'Beendet ein Gewinnspiel sofort.',
  'Draws new winners for an ended giveaway.': 'Lost neue Gewinner für ein beendetes Gewinnspiel aus.',
  "Shows your rank card (or another member's).": 'Zeigt deine Rank-Card (oder die eines anderen Mitglieds).',
  'Shows the top 10 of the leaderboard.': 'Zeigt die Top 10 der Rangliste.',
  "Sets a member's level.": 'Setzt das Level eines Mitglieds.',
  'Gives XP (or takes it away with a negative value).': 'Gibt (oder entzieht mit negativem Wert) XP.',
  'Warns a member.': 'Verwarnt ein Mitglied.',
  'Removes a mute.': 'Hebt eine Stummschaltung auf.',
  'Bans a member (optionally for a limited time).': 'Bannt ein Mitglied (optional zeitlich begrenzt).',
  'Lifts a ban.': 'Hebt einen Bann auf.',
  "Shows a member's moderation entries.": 'Zeigt die Einträge eines Mitglieds.',
  'Removes a warning (case number).': 'Entfernt eine Verwarnung (Fall-Nummer).',
  "Clears all of a member's warnings.": 'Setzt alle Verwarnungen eines Mitglieds zurück.',
  'Starts a poll. Separate options with |, optionally with a duration.':
    'Startet eine Umfrage. Optionen mit | trennen, optional mit Dauer.',
  'Reminds you after a certain time.': 'Erinnert dich nach einer bestimmten Zeit.',
  'Shows your open reminders.': 'Zeigt deine offenen Erinnerungen.',
  'Deletes one of your reminders.': 'Löscht eine deiner Erinnerungen.',
  'Opens a new support ticket.': 'Öffnet ein neues Support-Ticket.',
  'Closes the current ticket.': 'Schließt das aktuelle Ticket.',
  'Adds a member to the ticket.': 'Fügt ein Mitglied zum Ticket hinzu.',
  'Removes a member from the ticket.': 'Entfernt ein Mitglied aus dem Ticket.',
  'Sends the ticket panel to the configured room.': 'Sendet das Ticket-Panel in den eingestellten Raum.',

  // Befehlsliste: Aufrufe
  '[command]': '[Befehl]',
  '[@user]': '[@Nutzer]',
  '<duration> <winners> <prize>': '<Dauer> <Gewinner> <Preis>',
  '[page]': '[Seite]',
  '@user <level>': '@Nutzer <Level>',
  '@user <XP>': '@Nutzer <XP>',
  '@user [reason]': '@Nutzer [Grund]',
  '@user <duration, e.g. 10m/2h/1d> [reason]': '@Nutzer <Dauer, z. B. 10m/2h/1d> [Grund]',
  '@user [duration] [reason]': '@Nutzer [Dauer] [Grund]',
  '@user': '@Nutzer',
  '<case no.>': '<Fall-Nr.>',
  '<count> [@user]': '<Anzahl> [@Nutzer]',
  '[duration] question | option 1 | option 2 …': '[Dauer] Frage | Option 1 | Option 2 …',
  '<duration> <text>': '<Dauer> <Text>',
  '<no.>': '<Nr.>',

  // Bild-Scanner
  'No SHA-256 hashes found.': 'Keine SHA-256-Hashes gefunden.',
  'Invalid hash.': 'Ungültiger Hash.',
  'Format: owner/model': 'Format: besitzer/modell',
  'Enter tags without spaces or commas': 'Tags ohne Leerzeichen und Kommas angeben',
  'Enter at least one tag': 'Mindestens ein Tag angeben',

  // Matrix
  'Message not found. Are the room and message link correct?': 'Nachricht nicht gefunden. Stimmen Raum und Nachrichten-Link?',
  'Matrix server: {1} (missing bot permission?) – {2}': 'Matrix-Server: {1} (fehlende Bot-Berechtigung?) – {2}',
  'The bot lacks admin rights (power level 100) in: {1}': 'Dem Bot fehlen Admin-Rechte (Power-Level 100) in: {1}',
  'This member is not in any room.': 'Dieses Mitglied ist in keinem Raum.',
  'This member is not banned.': 'Dieses Mitglied ist nicht gebannt.',
  'This member is not muted.': 'Dieses Mitglied ist nicht stummgeschaltet.',
  'No alert room is configured.': 'Es ist kein Alarm-Raum eingestellt.',
  'No server admin is configured to be pinged.': 'Es ist kein Server-Admin eingestellt, der gepingt werden soll.',
  'The message could not be sent. Is the bot allowed to write there?':
    'Die Nachricht konnte nicht gesendet werden. Darf der Bot dort schreiben?',
  'Not in the alert room and therefore unreachable: {1}': 'Nicht im Alarm-Raum und deshalb nicht erreichbar: {1}',
  "The bot can't get into the room {1}. Please invite it there. ({2})":
    'Der Bot kommt nicht in den Raum {1}. Bitte lade ihn dort ein. ({2})',
  'Enter a room ID (!…) or alias (#name:server.tld)': 'Raum-ID (!…) oder Alias (#name:server.tld) angeben',
  'Invalid room ID': 'Ungültige Raum-ID',
  'Invalid Matrix ID (format @name:server.tld)': 'Ungültige Matrix-ID (Format @name:server.tld)',
  'Invalid message ID': 'Ungültige Nachrichten-ID',
  'Mutes a member in all rooms.': 'Schaltet ein Mitglied in allen Räumen stumm.',
  'Ends a poll immediately (reply to the poll or give a link to the message).':
    'Beendet eine Umfrage sofort (Antwort auf die Umfrage oder Link zur Nachricht).',
  '<@name:server> [reason]': '<@name:server> [Grund]',
  '<message link> (or as a reply)': '<Nachrichten-Link> (oder als Antwort)',
  '<message link> [count]': '<Nachrichten-Link> [Anzahl]',

  // Räume & Rechte
  'The bot is not in this space.': 'Der Bot ist nicht in diesem Space.',
  'The bot is not in this room.': 'Der Bot ist nicht in diesem Raum.',
  'This is a space, not a room. Messages can only be sent to rooms.': 'Das ist ein Space, kein Raum. Nachrichten gehen nur in Räume.',
  'Invalid room ID.': 'Ungültige Raum-ID.',
  'The room does not belong to this space.': 'Der Raum gehört nicht zu diesem Space.',
  'At most {1} templates per space.': 'Höchstens {1} Vorlagen pro Space.',
  'Only links starting with http://, https:// or mxc://': 'Nur Links mit http://, https:// oder mxc://',
  "The bot doesn't have enough rights in this room for that ({1}).": 'Dafür reichen die Rechte des Bots in diesem Raum nicht ({1}).',
  "This member's power level is at least as high as yours.": 'Das Power-Level dieses Mitglieds ist mindestens so hoch wie deins.',
  "Room version {1} doesn't support “Space members” yet (8 or newer is required).":
    'Raumversion {1} kann „Mitglieder des Space“ noch nicht (nötig ist 8 oder neuer).',
  "Room version {1} doesn't support asking to join yet (7 or newer is required).":
    'Raumversion {1} kann Beitrittsanfragen noch nicht (nötig ist 7 oder neuer).',
  "The room doesn't belong to a space.": 'Der Raum gehört zu keinem Space.',
  "Spaces can't be encrypted.": 'Spaces lassen sich nicht verschlüsseln.',
  "The bot couldn't read the room afterwards, because its encryption is turned off.":
    'Der Bot könnte den Raum danach nicht mehr lesen, weil seine Verschlüsselung abgeschaltet ist.',
  "Creators have unlimited rights in this room, that can't be changed.":
    'Ersteller haben in diesem Raum unbegrenzte Rechte, das lässt sich nicht ändern.',
  "The bot doesn't change its own rights, as it might lock itself out.":
    'Sich selbst ändert der Bot die Rechte nicht, sonst sperrt er sich womöglich aus.',
  'This member has at least as many rights as the bot. Only someone above them can change that.':
    'Dieses Mitglied hat mindestens so viele Rechte wie der Bot. Das kann nur ändern, wer darüber steht.',
  "That doesn't work with the bot itself.": 'Das geht nicht mit dem Bot selbst.',
  'This is not a space.': 'Das ist kein Space.',
  'The room has to be in a space for that.': 'Dafür muss der Raum in einem Space liegen.',
  'Encryption is turned off in the bot.': 'Die Verschlüsselung ist im Bot abgeschaltet.',
  "This room address doesn't exist.": 'Diese Raum-Adresse gibt es nicht.',
  "The bot can't join this room without an invite. Invite it in the room.":
    'Der Bot darf diesen Raum nicht ohne Einladung betreten. Lade ihn im Raum ein.',
  'This is an open ticket. Close it on the tickets page.': 'Das ist ein offenes Ticket. Schließe es auf der Ticket-Seite.',
  "A space can't be inside itself.": 'Ein Space kann nicht in sich selbst liegen.',
  'The bot has to be a Synapse admin for that (SYNAPSE_ADMIN=true in the .env).':
    'Dafür muss der Bot Synapse-Admin sein (SYNAPSE_ADMIN=true in der .env).',
  "Synapse couldn't give the bot any rights: {1} This only works if someone from this homeserver is an admin there.":
    'Synapse konnte dem Bot keine Rechte geben: {1} Das klappt nur, wenn jemand von diesem Homeserver dort Admin ist.',
  'The image scanner is not active in any space.': 'Der Bild-Scanner ist in keinem Space aktiv.',
  'Rooms & permissions': 'Räume & Rechte',
  'Information about this space.': 'Infos über diesen Space.',
  'Information about this room.': 'Infos über diesen Raum.',
  'Kicks a member from all rooms of the space.': 'Wirft ein Mitglied aus allen Räumen des Space.',
  'Deletes the latest messages in the room (max. {1}), optionally only from one user.':
    'Löscht die letzten Nachrichten im Raum (max. {1}), optional nur von einem Nutzer.',
  "Shows or sets a member's power level in the whole space (with “here” only in this room).":
    'Zeigt oder setzt das Power-Level eines Mitglieds im ganzen Space (mit „here“ nur in diesem Raum).',
  'Shows who is a moderator here.': 'Zeigt, wer hier Moderator ist.',
  'Invites someone to this room (or to another one).': 'Lädt jemanden in diesen Raum ein (oder in einen anderen).',
  'Changes the topic of this room.': 'Ändert das Thema dieses Raums.',
  'Renames this room.': 'Benennt diesen Raum um.',
  'Pins a message (as a reply to it or with a link).': 'Heftet eine Nachricht an (als Antwort darauf oder mit Link).',
  'Unpins a message.': 'Löst eine angeheftete Nachricht.',
  '[@user] [level] [here]': '[@Nutzer] [Level] [here]',
  '@user [#room]': '@Nutzer [#Raum]',
  '<text>': '<Text>',
  '<name>': '<Name>',
  '[message link]': '[Nachrichten-Link]',

  // Bot und Verschlüsselung
  'The bot is not signed in yet.': 'Der Bot ist noch nicht angemeldet.',
  'The room is encrypted, but encryption is turned off in the bot.':
    'Der Raum ist verschlüsselt, aber die Verschlüsselung ist im Bot abgeschaltet.',
  'The image could not be loaded (unreachable, not an image or larger than 10 MB): {1}':
    'Das Bild konnte nicht geladen werden (nicht erreichbar, kein Bild oder größer als 10 MB): {1}',
  'Empty message': 'Leere Nachricht',
  'Invalid media address': 'Ungültige Medien-Adresse',
  'Message not found or deleted': 'Nachricht nicht gefunden oder gelöscht',
  'Encryption is turned off': 'Verschlüsselung ist abgeschaltet',
  'Turned off in the .env (MATRIX_E2EE=false).': 'In der .env abgeschaltet (MATRIX_E2EE=false).',
  'The access token does not belong to a device. Encryption needs a sign-in with password.':
    'Das Access-Token gehört zu keinem Gerät. Verschlüsselung braucht eine Anmeldung mit Passwort.',
  'The alert room is not reachable.': 'Der Alarm-Raum ist nicht erreichbar.',
  "I don't have the permissions (or the member's power level is at least as high as mine).":
    'Dem Bot fehlen die Berechtigungen (oder das Power-Level des Mitglieds ist mindestens so hoch wie seins).',
  'Your ticket is being created.': 'Das Ticket wird gerade angelegt.',
  "The homeserver doesn't allow me to create rooms.": 'Der Homeserver erlaubt dem Bot nicht, Räume anzulegen.',
  'The ticket room could not be created.': 'Der Ticket-Raum konnte nicht erstellt werden.',
  'Only hex characters (0–9, a–f)': 'Nur Hex-Zeichen (0–9, a–f)',
  'Analysis thread exited (code {1}).': 'Analyse-Thread beendet (Code {1}).',
  'Tagger was stopped.': 'Tagger wurde gestoppt.',
  'Tagger is not ready.': 'Tagger ist nicht bereit.',
  'The image could not be decoded.': 'Bild konnte nicht dekodiert werden.',
  'selected_tags.csv lacks the expected columns name/category.': 'selected_tags.csv hat nicht die erwarteten Spalten name/category.',
  'Download of {1} failed (HTTP {2}). Is the model “{3}” correct?': 'Download von {1} fehlgeschlagen (HTTP {2}). Stimmt das Modell „{3}“?',

  // Policy-Listen & Takedown
  'Policy lists': 'Policy-Listen',
  'Policy list': 'Policy-Liste',
  Rule: 'Regel',
  'Manages the policy lists (compatible with Draupnir and Mjölnir): own rules, subscribed lists, sync.':
    'Verwaltet die Policy-Listen (kompatibel mit Draupnir und Mjölnir): eigene Regeln, abonnierte Listen, Abgleich.',
  'Blocks a room on your homeserver for everyone (removes all local members, purges it and prevents rejoining) and publishes a takedown rule in the own policy list. For a server, all of its rooms are blocked on your homeserver as well. Users are banned via the policy list.':
    'Sperrt einen Raum auf deinem Homeserver für alle (entfernt alle lokalen Mitglieder, löscht ihn und verhindert neue Beitritte) und veröffentlicht eine Takedown-Regel in der eigenen Policy-Liste. Bei einem Server werden auch alle seine Räume auf deinem Homeserver gesperrt. Nutzer werden über die Policy-Liste gebannt.',
  'Lifts a takedown: unblocks the room (or all rooms of the server) on your homeserver and removes the rule from the own policy list. Purged messages do not come back.':
    'Hebt einen Takedown auf: entsperrt den Raum (oder alle Räume des Servers) auf deinem Homeserver und entfernt die Regel aus der eigenen Policy-Liste. Gelöschte Nachrichten kommen nicht zurück.',
  "Deletes a member's messages in all rooms of this space (or in one room), or a single message via its link.":
    'Löscht die Nachrichten eines Mitglieds in allen Räumen dieses Space (oder in einem Raum) oder eine einzelne Nachricht über ihren Link.',
  'The bot cannot delete its own messages this way.': 'Eigene Nachrichten kann der Bot so nicht löschen.',
  'This room does not belong to this space.': 'Dieser Raum gehört nicht zu diesem Space.',
  'There is no own policy list yet. Create one first.': 'Es gibt noch keine eigene Policy-Liste. Lege zuerst eine an.',
  'The bot is no longer in its own policy list.': 'Der Bot ist nicht mehr in seiner eigenen Policy-Liste.',
  'An own policy list already exists.': 'Es gibt bereits eine eigene Policy-Liste.',
  'This alias is already taken.': 'Dieser Alias ist schon vergeben.',
  'Users look like @name:server.tld (wildcards * and ? are allowed).':
    'Nutzer sehen so aus: @name:server.tld (Platzhalter * und ? sind erlaubt).',
  'Rooms look like !id:server.tld, #alias:server.tld or a matrix.to link.':
    'Räume sehen so aus: !id:server.tld, #alias:server.tld oder ein matrix.to-Link.',
  'The alias {1} could not be resolved.': 'Der Alias {1} ließ sich nicht auflösen.',
  'Servers look like example.org (wildcards * and ? are allowed).': 'Server sehen so aus: example.org (Platzhalter * und ? sind erlaubt).',
  'This rule would lock out your own homeserver.': 'Diese Regel würde deinen eigenen Homeserver aussperren.',
  'Bot admins and the bot itself cannot be banned by a policy.': 'Bot-Admins und der Bot selbst können nicht per Policy gebannt werden.',
  'Unknown rule type.': 'Unbekannter Regeltyp.',
  'Enter a room ID (!…), an alias (#name:server.tld) or a matrix.to link.':
    'Gib eine Raum-ID (!…), einen Alias (#name:server.tld) oder einen matrix.to-Link ein.',
  'Enter a room ID (!…), an alias (#name:server.tld) or a matrix.to link':
    'Gib eine Raum-ID (!…), einen Alias (#name:server.tld) oder einen matrix.to-Link ein',
  'This is your own policy list, it always applies.': 'Das ist deine eigene Policy-Liste, sie gilt immer.',
  'This list is already subscribed.': 'Diese Liste ist schon abonniert.',
  'The bot could not join the list ({1}).': 'Der Bot konnte der Liste nicht beitreten ({1}).',
  'This list is not subscribed.': 'Diese Liste ist nicht abonniert.',
  'Bot admins and the bot itself cannot be taken down.': 'Für Bot-Admins und den Bot selbst gibt es keinen Takedown.',
  'This is one of the policy lists.': 'Das ist eine der Policy-Listen.',
  'No own policy list, nothing was published.': 'Keine eigene Policy-Liste, es wurde nichts veröffentlicht.',
  'The bot is not a Synapse admin (SYNAPSE_ADMIN=true), the room was not blocked.':
    'Der Bot ist kein Synapse-Admin (SYNAPSE_ADMIN=true), der Raum wurde nicht gesperrt.',
  'The bot is not a Synapse admin (SYNAPSE_ADMIN=true), rooms of this server were not blocked on your homeserver.':
    'Der Bot ist kein Synapse-Admin (SYNAPSE_ADMIN=true), Räume dieses Servers wurden auf deinem Homeserver nicht gesperrt.',
  'The room was already blocked.': 'Der Raum war bereits gesperrt.',
  'Synapse reported an error.': 'Synapse hat einen Fehler gemeldet.',
  'This takedown does not exist.': 'Diesen Takedown gibt es nicht.',
  'Manages the whitelist: rooms, users and servers on it are never blocked, banned or locked out, no matter what a policy list or takedown says. It stays local and is not published. Adding an entry lifts what Forseti already blocked because of it.':
    'Verwaltet die Whitelist: Räume, Nutzer und Server darauf werden nie gesperrt, gebannt oder ausgesperrt, egal was eine Policy-Liste oder ein Takedown sagt. Sie bleibt lokal und wird nicht veröffentlicht. Beim Eintragen hebt Forseti auf, was es deswegen schon gesperrt hat.',
  'This is on the whitelist. Remove it from the whitelist first.': 'Das steht auf der Whitelist. Entferne es zuerst von der Whitelist.',
  'An exception rule (allow) in a policy list covers this. Remove the exception first.':
    'Eine Ausnahme-Regel (allow) in einer Policy-Liste deckt das ab. Entferne zuerst die Ausnahme.',
  'This is already on the whitelist.': 'Das steht schon auf der Whitelist.',
  'The whitelist is full.': 'Die Whitelist ist voll.',
  'This is not on the whitelist.': 'Das steht nicht auf der Whitelist.',
  'Please enter an entity.': 'Bitte eine Entität eingeben.',
  'Please enter a room.': 'Bitte einen Raum eingeben.',
  'Only letters, numbers and . _ = - /': 'Nur Buchstaben, Zahlen und . _ = - /',
  '{1}: missing permission for m.room.server_acl': '{1}: Recht für m.room.server_acl fehlt',
};
