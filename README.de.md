<p align="center"><img src="apps/dashboard/public/logo-192.png" alt="Forseti-Logo" width="128" height="128"></p>

# Forseti

Moderations- und Community-Bot für Matrix mit Web-Dashboard. Selbst gehostet, gebaut für Synapse, läuft in Docker.

Version 1.4.0 · [Changelog](CHANGELOG.md) · [English](README.md)

**Support-Space: [#forsetis-support-space:mochiart.moe](https://matrix.to/#/#forsetis-support-space:mochiart.moe)**<br>
**Owner: [@aimiko:mochiart.moe](https://matrix.to/#/@aimiko:mochiart.moe)**

## Screenshots

<details>
<summary><b>Dashboard ansehen</b> (zum Ausklappen klicken)</summary>

Die Bilder zeigen das Dashboard auf Englisch. Unter *Konto & Sicherheit* lässt es sich auf Deutsch umstellen.

### Space

<table>
  <tr>
    <td width="50%"><b>Übersicht</b><br><img src="screenshots/01-overview.png" alt="Übersicht"></td>
    <td width="50%"><b>Allgemeine Einstellungen</b><br><img src="screenshots/02-general.png" alt="Allgemeine Einstellungen"></td>
  </tr>
  <tr>
    <td><b>Räume &amp; Rechte</b><br><img src="screenshots/03-rooms.png" alt="Räume und Rechte"></td>
    <td><b>Raum-Einstellungen</b><br><img src="screenshots/04-room-settings.png" alt="Raum-Einstellungen"></td>
  </tr>
  <tr>
    <td><b>Befehlsliste</b><br><img src="screenshots/05-command-list.png" alt="Befehlsliste"></td>
    <td><b>Konto &amp; Sicherheit</b><br><img src="screenshots/06-account-security.png" alt="Konto und Sicherheit"></td>
  </tr>
</table>

### Moderation

<table>
  <tr>
    <td width="50%"><b>Moderations-Log und manuelle Aktionen</b><br><img src="screenshots/10-moderation.png" alt="Moderation"></td>
    <td width="50%"><b>Auto-Moderation</b><br><img src="screenshots/11-auto-moderation.png" alt="Auto-Moderation"></td>
  </tr>
  <tr>
    <td><b>Policy-Listen</b><br><img src="screenshots/20-policy-lists.png" alt="Policy-Listen"></td>
    <td><b>Abonnierte Listen und Takedown</b><br><img src="screenshots/21-policy-takedown.png" alt="Abonnierte Listen und Takedown"></td>
  </tr>
  <tr>
    <td colspan="2"><b>Inaktivität</b><br><img src="screenshots/12-inactivity.png" alt="Inaktivität"></td>
  </tr>
</table>

### Bild-Scanner

<table>
  <tr>
    <td width="50%"><b>Status und Alarm-Raum</b><br><img src="screenshots/22-image-scanner.png" alt="Bild-Scanner"></td>
    <td width="50%"><b>Tags, Aktionen und Modell</b><br><img src="screenshots/23-image-scanner-settings.png" alt="Bild-Scanner-Einstellungen"></td>
  </tr>
  <tr>
    <td colspan="2"><b>Hash-Blockliste</b><br><img src="screenshots/24-image-scanner-blocklist.png" alt="Hash-Blockliste"></td>
  </tr>
</table>

### Community

<table>
  <tr>
    <td width="50%"><b>Willkommen &amp; Abschied</b><br><img src="screenshots/30-welcome.png" alt="Willkommen"></td>
    <td width="50%"><b>Level &amp; XP</b><br><img src="screenshots/31-levels.png" alt="Level und XP"></td>
  </tr>
  <tr>
    <td><b>Tickets</b><br><img src="screenshots/32-tickets.png" alt="Tickets"></td>
    <td><b>Highlights</b><br><img src="screenshots/33-highlights.png" alt="Highlights"></td>
  </tr>
</table>

### Extras

<table>
  <tr>
    <td width="50%"><b>Umfragen</b><br><img src="screenshots/40-polls.png" alt="Umfragen"></td>
    <td width="50%"><b>Gewinnspiele</b><br><img src="screenshots/41-giveaways.png" alt="Gewinnspiele"></td>
  </tr>
  <tr>
    <td><b>Eigene Befehle</b><br><img src="screenshots/43-custom-commands.png" alt="Eigene Befehle"></td>
    <td><b>Befehls-Editor</b><br><img src="screenshots/44-custom-command-editor.png" alt="Befehls-Editor"></td>
  </tr>
  <tr>
    <td><b>Nachrichten als Bot</b><br><img src="screenshots/45-messages.png" alt="Nachrichten"></td>
    <td><b>Erinnerungen</b><br><img src="screenshots/42-reminders.png" alt="Erinnerungen"></td>
  </tr>
</table>

</details>

## Features

**Moderation**

- Verwarnen, Stummschalten, Kicken und Bannen, auf Wunsch zeitlich begrenzt
- Strafen gelten im ganzen Space und in allen seinen Räumen, Banne auch in später angelegten
- `!redact @nutzer` löscht alle Nachrichten eines Mitglieds im ganzen Space (auch aus dem Dashboard)
- Auto-Moderation gegen Spam, Wiederholungen, Massen-Erwähnungen, Großschreibung, verbotene Wörter und Links
- Automatische Strafen ab einer einstellbaren Zahl von Verwarnungen
- Ein gemeinsamer Log-Raum für alle Spaces, DM an das betroffene Mitglied
- Meldet neue Versionen mit @room im Log-Raum (abschaltbar unter *Allgemein*)

**Policy-Listen** (kompatibel mit Draupnir und Mjölnir)

- Eigene Ban-Liste als Matrix-Raum (MSC2313, Raumtyp `m.policy`), die andere Bots abonnieren können
- Listen anderer Communities abonnieren, neue Regeln gelten sofort
- Gelistete Nutzer werden in allen Räumen deiner Spaces gebannt, auch wenn sie später beitreten
- Gelistete Server werden per Server-ACL ausgesperrt, der eigene Homeserver nie
- Platzhalter (`@*:spam.example`), Ausnahmen und gehashte Regeln werden unterstützt
- `!takedown` legt einen Raum auf deinem Homeserver still: lokale Mitglieder werden entfernt, der Raum gelöscht, und niemand von deinem Server kann ihm wieder beitreten
- Ein Takedown auf einen ganzen Server sperrt auch dessen Räume auf deinem Homeserver, deine Nutzer können ihnen nicht beitreten
- Eine lokale Whitelist kommt vor jeder Liste und jedem Takedown: Räume, Nutzer und Server darauf werden nie gesperrt, gebannt oder ausgesperrt

**Bild-Scanner**

- Prüft Bilder mit dem WD-Tagger-Modell, auch in verschlüsselten Räumen
- Löscht Treffer und pingt die Server-Admins in einem festen Alarm-Raum
- SHA-256-Blockliste, bekannte Dateien werden ohne das Modell erkannt
- Kann Dateien auf dem ganzen Homeserver sperren (Quarantäne)

**Inaktivität**

- Kickt Mitglieder, die eine einstellbare Zahl von Tagen weder geschrieben noch Medien gesendet noch reagiert haben
- Vorwarnung per DM, Ausnahmeliste, Probelauf ohne Folgen

**Räume und Rechte**

- Jeden Raum des Bots im Dashboard verwalten: Power-Level, Mitglieder, Name, Thema, Zutritt, Verschlüsselung
- Räume und Spaces anlegen, beitreten und verlassen

**Dashboard**

- *Global* (gilt für alle Spaces): Homeserver-Übersicht, Allgemein, Räume & Rechte, Befehlsliste, Bild-Scanner und Policy-Listen
- *Space* (nur für den gewählten Space): Übersicht, Auto-Moderation, Moderation, Inaktivität, Community und Extras. Auswahlfelder zeigen dort nur die Räume dieses Space
- Homeserver-Übersicht mit allen Spaces, Diagrammen und den letzten Mod-Einträgen
- Profilbild und Anzeigename des Bots direkt im Dashboard ändern (Klick auf den Bot unten links)

**Community**

- Eigene Befehle wie `!rules`, mit Bildern, Platzhaltern, Raum-Einladungen und Abklingzeit
- Willkommensnachricht mit Bild, DM und Einladungen in weitere Räume, dazu eine Abschiedsnachricht
- Level und XP mit Rangkarten, Rangliste und Belohnungen (Raum-Einladungen, Power-Level)
- Tickets als private, verschlüsselte Räume, mit Transkript beim Schließen
- Umfragen, Gewinnspiele, Erinnerungen
- Highlights: beliebte Nachrichten landen in einem eigenen Raum
- Nachrichten im Namen des Bots schreiben, als Vorlage speichern und später bearbeiten

**Sonstiges**

- Ende-zu-Ende-Verschlüsselung
- Dashboard auf Deutsch und Englisch, Zwei-Faktor-Anmeldung ist Pflicht
- SQLite, keine externe Datenbank

Der Bot schreibt im Chat auf Englisch. Willkommens-, Level-, Ticket- und andere Texte lassen sich im Dashboard ändern.

## Installation mit Docker

Du brauchst einen Linux-Server mit Docker und dem Compose-Plugin sowie einen Synapse-Homeserver, den du verwaltest. Mit eingeschaltetem Bild-Scanner braucht der Bot bis zu 1 GB RAM.

**1. Dateien auf den Server kopieren**

Leg diesen Ordner auf den Server, zum Beispiel nach `/opt/forseti`, und öffne dort eine Shell. Alle folgenden Befehle laufen in diesem Ordner.

**2. Konto für den Bot anlegen**

In diesem Beispiel heißt der Synapse-Container `synapse`:

```bash
docker exec -it synapse register_new_matrix_user -c /data/homeserver.yaml http://localhost:8008 -u forseti --no-admin
```

Mit `-a` statt `--no-admin` wird der Bot Synapse-Admin. Das braucht er nur für Takedowns, um Dateien serverweit zu sperren, um sein eigenes Nachrichten-Limit aufzuheben und um sich in Räumen Admin-Rechte zu geben. Denk daran, dass ein Admin-Konto Zugriff auf den ganzen Homeserver hat.

**3. Konfigurieren**

```bash
cp .env.example .env
nano .env
```

| Variable | Was eintragen |
|---|---|
| `MATRIX_HOMESERVER_URL` | Adresse deines Synapse, z. B. `https://matrix.example.com` |
| `MATRIX_USER`, `MATRIX_PASSWORD` | Zugangsdaten des Bot-Kontos |
| `BOT_OWNER_IDS` | Deine Matrix-ID, z. B. `@admin:example.com` |
| `SYNAPSE_ADMIN` | `true`, wenn du den Bot zum Synapse-Admin gemacht hast |
| `GUARD_ALERT_ROOM` | Alarm-Raum für den Bild-Scanner (geht auch später im Dashboard) |

Alles Weitere ist in der `.env.example` erklärt. Läuft Synapse auf demselben Docker-Host, kann der Bot dessen Netzwerk nutzen, statt über die öffentliche Adresse zu gehen. Ein Beispiel steht am Ende der `docker-compose.yml`.

**4. Starten**

```bash
docker compose up -d --build
docker compose logs -f bot
```

Der erste Build dauert ein paar Minuten. Wenn der Bot bereit ist, zeigt das Log eine Zeile, die mit `Bereit:` beginnt, mit der Zahl der Spaces und Räume.

**5. Dashboard einrichten**

Im Log steht ein Einrichtungscode. Öffne `http://127.0.0.1:3000`, gib den Code ein und lege Benutzername, Passwort und Zwei-Faktor-Anmeldung fest. Bewahre die Backup-Codes sicher auf.

Das Dashboard lauscht nur auf localhost. Von deinem eigenen Rechner aus erreichst du es über einen SSH-Tunnel (`ssh -L 3000:127.0.0.1:3000 du@server`) oder du richtest HTTPS ein wie unten beschrieben.

**6. Bot einladen**

Lade den Bot in deinen Space ein und gib ihm im Space und in jedem Raum Power-Level 100. Öffentlichen Räumen des Space tritt er selbst bei, für private Räume braucht er eine Einladung. Standardmäßig nimmt er nur Einladungen von Konten deines eigenen Homeservers an (`MATRIX_INVITES`).

### Dashboard über HTTPS

Setz einen Reverse-Proxy vor Port 3000. Mit Caddy:

```caddy
bot.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Mit nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Danach in der `.env` `COOKIE_SECURE=true` und `TRUST_PROXY=true` setzen und `docker compose up -d` ausführen.

### Nachrichten-Limit

Synapse bremst normale Konten ziemlich stark, der Bot antwortet dann verspätet. Mit `SYNAPSE_ADMIN=true` hebt der Bot sein Limit beim Start selbst auf. Sonst nimmst du den Access-Token eines Synapse-Admins:

```bash
curl -X POST -H "Authorization: Bearer ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"messages_per_second": 0, "burst_count": 0}' \
  'http://localhost:8008/_synapse/admin/v1/users/@forseti:example.com/override_ratelimit'
```

### Update

Bot stoppen, Backup machen, Dateien ersetzen (`data` und `.env` behalten) und neu bauen:

```bash
docker compose stop bot
sudo tar czf backup-$(date +%F).tar.gz --exclude=data/models data
docker compose up -d --build
```

Die Datenbank wird beim Start migriert. Zurück auf eine ältere Version geht es nur mit dem Backup.

Forseti schaut einmal pro Stunde auf GitHub nach einem neuen Release und meldet es mit @room im Log-Raum, jede Version nur einmal. Abschalten lässt sich das im Dashboard unter *Allgemein* → *Update-Benachrichtigung*. Die Anfrage an GitHub enthält nur die laufende Versionsnummer.

In `data` liegt alles, auch die Schlüssel für verschlüsselte Räume. Ohne sie kann der Bot alte Nachrichten nicht mehr lesen. Starte nie zwei Instanzen mit demselben Konto oder demselben `data`-Ordner.

### Dashboard-Passwort oder 2FA verloren

Das setzt nur die Dashboard-Anmeldung zurück, sonst nichts:

```bash
docker compose exec -u node bot node apps/bot/scripts/reset-admin.mjs --yes
docker compose restart bot
```

## Befehle

Das Standard-Präfix ist `!` und lässt sich im Dashboard ändern. Eine Erwähnung des Bots funktioniert ebenfalls als Präfix. Dauern schreibst du als `30s`, `10m`, `2h`, `1d` oder `1w`.

Moderator ist, wer im Space mindestens Power-Level 50 hat. Den Wert änderst du unter *Allgemein*, dort lassen sich auch einzelne Konten eintragen. Beides gilt für alle Spaces. Bot-Admins sind die Konten in `BOT_OWNER_IDS` und die, die du unter *Policy-Listen* einträgst.

<details>
<summary><b>Alle Chat-Befehle</b> (zum Ausklappen klicken)</summary>

#### Allgemein

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!help [Befehl]` | alle | Liste der Befehle oder Details zu einem Befehl |
| `!ping` | alle | Prüft, ob der Bot antwortet |
| `!avatar [@nutzer]` | alle | Zeigt das Profilbild eines Mitglieds |
| `!spaceinfo` | alle | Infos über den Space |
| `!roominfo` | alle | Infos über den aktuellen Raum |
| `!mods` | alle | Zeigt, wer Moderator ist |

#### Moderation

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!warn @nutzer [Grund]` | Mods | Verwarnt ein Mitglied |
| `!mute @nutzer <Dauer> [Grund]` | Mods | Schaltet ein Mitglied in allen Räumen des Space stumm |
| `!unmute @nutzer [Grund]` | Mods | Hebt eine Stummschaltung auf |
| `!kick @nutzer [Grund]` | Mods | Kickt ein Mitglied aus allen Räumen des Space |
| `!ban @nutzer [Dauer] [Grund]` | Mods | Bannt ein Mitglied, dauerhaft oder auf Zeit |
| `!unban @nutzer [Grund]` | Mods | Hebt einen Bann auf |
| `!warnings @nutzer` | Mods | Zeigt den Moderationsverlauf eines Mitglieds |
| `!delwarn <Fall>` | Mods | Entfernt eine einzelne Verwarnung |
| `!clearwarns @nutzer` | Mods | Entfernt alle Verwarnungen eines Mitglieds |
| `!del <Anzahl> [@nutzer]` | Mods | Löscht die letzten Nachrichten im Raum (höchstens 500), auf Wunsch nur die eines Mitglieds |
| `!redact @nutzer [max. pro Raum] [#raum]` | Mods | Löscht die Nachrichten eines Mitglieds in allen Räumen des Space oder in einem Raum |
| `!redact <Nachrichten-Link>` | Mods | Löscht eine einzelne Nachricht |

#### Räume und Rechte

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!power [@nutzer] [Level] [here]` | Mods | Zeigt oder setzt ein Power-Level im ganzen Space, mit `here` nur in diesem Raum |
| `!invite @nutzer [#raum]` | Mods | Lädt jemanden in diesen oder einen anderen Raum ein |
| `!name <Name>` | Mods | Benennt den Raum um |
| `!topic <Text>` | Mods | Ändert das Raumthema |
| `!pin [Nachrichten-Link]` | Mods | Heftet eine Nachricht an (darauf antworten oder Link angeben) |
| `!unpin [Nachrichten-Link]` | Mods | Löst eine angeheftete Nachricht |

#### Policy-Listen

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!policy list` | Bot-Admins | Zeigt deine Liste und die abonnierten |
| `!policy ban <Entität> [Grund]` | Bot-Admins | Fügt eine Ban-Regel für einen Nutzer, Raum oder Server hinzu (Platzhalter erlaubt) |
| `!policy allow <Entität>` | Bot-Admins | Fügt eine Ausnahme hinzu |
| `!policy unban <Entität>` | Bot-Admins | Entfernt die Regeln für eine Entität und hebt die Banne auf, die sie ausgelöst haben |
| `!policy watch <Raum>` | Bot-Admins | Abonniert eine andere Liste (Alias, Raum-ID oder matrix.to-Link) |
| `!policy unwatch <Raum>` | Bot-Admins | Beendet ein Abo |
| `!policy create <Name> [#alias] [Kürzel]` | Bot-Admins | Legt deine eigene Liste an |
| `!policy sync` | Bot-Admins | Wendet alle Regeln sofort an |
| `!takedown <Raum \| @nutzer \| Server> [Grund]` | Bot-Admins | Legt einen Raum auf deinem Homeserver still, bannt einen Nutzer über deine Liste oder sperrt einen ganzen Server (Server-ACL und alle seine Räume auf deinem Homeserver). Fragt nach einer Bestätigung. |
| `!takedown confirm` / `!takedown cancel` | Bot-Admins | Bestätigt oder bricht ab, innerhalb von 2 Minuten |
| `!untakedown <Raum \| @nutzer \| Server>` | Bot-Admins | Hebt einen Takedown auf. Gelöschte Nachrichten kommen nicht zurück. |
| `!whitelist [list]` | Bot-Admins | Zeigt die Whitelist |
| `!whitelist add <Raum \| @nutzer \| Server> [Notiz]` | Bot-Admins | Trägt etwas in die Whitelist ein und hebt auf, was der Bot deswegen schon gesperrt hat |
| `!whitelist remove <Eintrag>` | Bot-Admins | Nimmt einen Eintrag von der Whitelist, danach greifen die Regeln wieder |

#### Level

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!rank [@nutzer]` | alle | Rangkarte |
| `!leader [Seite]` | alle | Rangliste |
| `!setlevel @nutzer <Level>` | Mods | Setzt das Level eines Mitglieds |
| `!givexp @nutzer <XP>` | Mods | Gibt XP, mit negativer Zahl werden sie abgezogen |

#### Tickets

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!ticket` | alle | Öffnet ein Support-Ticket |
| `!close` | Ersteller, Team | Schließt das aktuelle Ticket |
| `!tadd @nutzer` | Team | Holt jemanden ins Ticket |
| `!tremove @nutzer` | Team | Entfernt jemanden aus dem Ticket |
| `!ticketpanel` | Mods | Sendet das Ticket-Panel in den eingestellten Raum |

#### Umfragen und Gewinnspiele

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!poll [Dauer] Frage \| Option 1 \| Option 2 …` | Mods, oder alle, wenn eingeschaltet | Startet eine Umfrage |
| `!endpoll <Nachrichten-Link>` | Mods | Beendet eine Umfrage sofort (oder darauf antworten) |
| `!giveaway <Dauer> <Gewinner> <Preis>` | Mods | Startet ein Gewinnspiel |
| `!gend <Nachrichten-Link>` | Mods | Beendet ein Gewinnspiel sofort (oder darauf antworten) |
| `!greroll <Nachrichten-Link> [Anzahl]` | Mods | Zieht neue Gewinner |

#### Erinnerungen

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!remind <Dauer> <Text>` | alle | Erinnert dich nach der angegebenen Zeit |
| `!reminders` | alle | Zeigt deine offenen Erinnerungen |
| `!delreminder <Nr.>` | alle | Löscht eine deiner Erinnerungen |

Aliase: `!commands` (help), `!av` (avatar), `!space` und `!serverinfo` (spaceinfo), `!team` (mods), `!timeout` / `!untimeout` (mute / unmute), `!infractions` (warnings), `!unwarn` (delwarn), `!purge` und `!clear` (del), `!purgeuser` (redact), `!rename` (name), `!powerlevel` (power), `!policies` und `!banlist` (policy), `!allowlist` (whitelist), `!level` und `!xp` (rank), `!leaderboard`, `!levels`, `!top` und `!lb` (leader), `!addxp` (givexp), `!new` (ticket), `!gstart` (giveaway), `!reminder` (remind), `!unremind` (delreminder).

Eigene Befehle, die du im Dashboard anlegst, stehen ebenfalls in `!help`.

</details>

Platzhalter für eigene Texte: `{user}`, `{user.name}`, `{server}`, `{memberCount}`, `{channel}`, `{level}`, `{args}`, `{target}`, `{random:a|b|c}`, `{range:1-100}`. Welche in welchem Textfeld gehen, zeigt das Dashboard.

## Bild-Scanner

1. Privaten Raum anlegen und den Bot und alle Server-Admins einladen.
2. Die Raum-ID als `GUARD_ALERT_ROOM` in die `.env` oder im Dashboard unter *Bild-Scanner* eintragen.
3. Festlegen, wer gepingt wird. Bleibt das Feld leer, sind es die `BOT_OWNER_IDS`.
4. Auf *Probe-Alarm senden* klicken.
5. Den Scanner für den Space einschalten. Beim ersten Mal lädt er das Modell (etwa 470 MB) von Hugging Face.

Damit auch Link-Vorschauen geprüft werden, muss in Synapse `url_preview_enabled: true` gesetzt sein.

Das Modell wurde mit Anime und Illustrationen trainiert. Bei echten Fotos ist es nicht zuverlässig, Videos werden gar nicht geprüft, und Fehlalarme kommen vor. Jede Meldung sollte sich ein Mensch ansehen. Bei Verdacht auf illegale Inhalte die Datei nicht herunterladen oder weiterleiten, sondern den Fall melden, z. B. bei jugendschutz.net, der Internet-Beschwerdestelle oder der Onlinewache der Polizei.

Scheitert in Synapse das Sperren einer Datei (HTTP 500), löscht der Bot Dateien deines eigenen Homeservers stattdessen. Dateien von anderen Servern bleiben dann erreichbar, und die Meldung sagt das.

## Policy-Listen

Eine Policy-Liste ist ein Matrix-Raum, dessen Zustands-Events Regeln enthalten: Bann, Takedown oder Ausnahme, jeweils für Nutzer, Räume oder Server. Forseti liest und schreibt dasselbe Format wie Draupnir und Mjölnir.

1. Unter *Policy-Listen* eine eigene Liste anlegen oder mit `!policy create Meine Liste #banlist`. Andere Bots abonnieren sie über Alias oder Raum-ID: bei Draupnir mit `!draupnir watch #banlist:example.com`, bei Mjölnir mit `!mjolnir watch #banlist:example.com`.
2. Um eine fremde Liste zu abonnieren, ihren Alias, ihre Raum-ID oder ihren matrix.to-Link eintragen. Der Bot tritt dem Raum bei.
3. Policy-Listen einschalten und festlegen, ob gelistete Nutzer gebannt und gelistete Server ausgesperrt werden. Das gilt für alle Spaces.

Der Bot braucht in deinen Räumen das Recht, zu bannen und `m.room.server_acl` zu senden (Power-Level 100 deckt beides ab). Bot-Admins und der Bot selbst werden nie gebannt, dein eigener Homeserver wird nie ausgesperrt. Entfernst du eine Regel aus deiner Liste, hebt der Bot die Banne auf, die er ihretwegen verhängt hat.

**Takedown**

Für Räume mit illegalen Inhalten, auch auf anderen Servern: `!takedown #raum:example.org Grund`, dann innerhalb von 2 Minuten `!takedown confirm`. Synapse entfernt alle Mitglieder deines Servers, löscht den Raum aus der Datenbank und blockiert jeden neuen Beitritt. Das braucht `SYNAPSE_ADMIN=true`. Die Regel für einen Raum wird in deiner Liste als SHA-256-Hash veröffentlicht: Andere Bots erkennen den Raum, Leser der Liste erfahren aber nicht, welcher es ist. Unter *Weitere Einstellungen* lässt sich das abschalten.

Takedowns von Nutzern und Servern werden immer lesbar veröffentlicht und zusätzlich als Bann (`m.ban`). So übernimmt sie jeder Bot, der deiner Liste folgt: Draupnir setzt den Takedown um, Mjölnir, das weder Takedowns noch Hashes kennt, den Bann. Regeln, die ältere Versionen als Hash veröffentlicht haben, werden automatisch umgestellt.

`!untakedown` hebt nur die Sperre auf. Gelöschte Inhalte sind weg. Takedowns aus abonnierten Listen werden nur angewendet, wenn du das unter *Weitere Einstellungen* einschaltest, und nie für Räume deiner eigenen Spaces.

**Takedown auf einen Server**

`!takedown example.org` sperrt den Server per Server-ACL aus deinen Räumen aus und sperrt seine Räume auf deinem Homeserver: alle Räume aus seinem öffentlichen Raumverzeichnis und alle Räume, die dein Homeserver kennt und die dort erstellt wurden oder dort ihren Alias haben. Lokale Mitglieder dieser Räume werden entfernt und die Räume gelöscht. Solange der Takedown besteht, behält der Bot den Server im Blick: Er liest dessen öffentliches Raumverzeichnis alle 6 Stunden neu ein und sperrt Räume, die seitdem dazugekommen sind, und er prüft alle 30 Sekunden die Räume, die dein Homeserver kennt. Wer also einem nicht gelisteten Raum dieses Servers beitritt, fliegt nach etwa einer halben Minute wieder raus. Takedowns einzelner Räume werden nicht erneut geprüft, dort gibt es nichts Neues zu finden. `!untakedown example.org` entsperrt alle wieder. Das braucht `SYNAPSE_ADMIN=true`, Räume deiner eigenen Spaces werden nie gesperrt.

**Whitelist**

Die Whitelist wird vor allem anderen geprüft: Räume, Nutzer und Server darauf werden nie gesperrt, gebannt oder ausgesperrt, egal was eine Policy-Liste oder ein Takedown sagt. So kannst du einen ganzen Server sperren und trotzdem einen seiner Räume offen lassen: `!whitelist add !raum:example.org`, oder im Dashboard unter *Policy-Listen*. Bei Nutzern und Servern sind Platzhalter erlaubt (`*.example.org`), Räume werden mit ihrer Raum-ID gespeichert (ein Alias wird beim Eintragen aufgelöst).

Beim Eintragen hebt der Bot auf, was er deswegen schon gesperrt hat: Er entsperrt den Raum, nimmt ihn aus dem Server-Takedown, hebt Takedowns dieses Nutzers oder Servers auf und die Bänne, die er über Policy-Listen verhängt hat. Bereits gelöschte Inhalte kommen nicht zurück. Einen Takedown auf etwas, das auf der Whitelist steht, lehnt der Bot ab. Server-Regeln mit Platzhalter, die einen freigegebenen Server treffen würden, lässt er im Server-ACL weg, weil ein ACL keine Ausnahmen kennt.

Die Whitelist ist lokal und wird nicht in deiner Policy-Liste veröffentlicht. Ausnahmen (`!policy allow`) in einer Liste funktionieren weiterhin. Nimmst du einen Eintrag wieder heraus, greifen die Regeln sofort wieder.

## Inaktivität

Der Bot muss in jedem Raum des Space sein, sonst übersieht er Aktivität. Klicke vor dem Einschalten auf *Jetzt prüfen*: Die Liste zeigt, wen es treffen würde, ohne dass etwas passiert. Moderatoren sind immer ausgenommen. Andere Bots und Bridges trägst du selbst ein, z. B. `@telegram_*:example.com`.

Mitlesen zählt nicht als Aktivität. Gespeichert wird nur der Zeitpunkt der letzten Aktivität, kein Inhalt.

## Probleme

| Problem | Lösung |
|---|---|
| Log meldet, dass die Anmeldung abgelehnt wurde | Zugangsdaten prüfen. Passwörter mit `$` oder `#` in einfache Anführungszeichen setzen. |
| Bot nimmt die Einladung nicht an | `MATRIX_INVITES` prüfen |
| Ein Raum fehlt im Dashboard | Der Bot ist nicht in dem Raum. Einladen oder unter *Räume & Rechte* beitreten. |
| „fehlende Bot-Berechtigung?“ | Dem Bot in dem Raum Power-Level 100 geben |
| Bot antwortet verzögert | Nachrichten-Limit aufheben, siehe oben |
| Keine Antwort in einem verschlüsselten Raum | Nachrichten von vor seinem Beitritt kann der Bot nicht lesen. Befehl noch einmal senden. |
| Policy-Liste: „Bot darf nicht schreiben“ | Dem Bot in der Liste mindestens Power-Level 50 geben |
| Server-ACL wird nicht gesetzt | Der Bot braucht das Recht, `m.room.server_acl` zu senden, meist Power-Level 100 |
| Sperren einer Datei scheitert mit Fehler 500 | Ein Synapse-Problem, siehe Synapse-Log. Mit Workern ab 1.152 `quarantined_media_changes` unter `stream_writers` prüfen. |

## Entwicklung

Node.js 24 oder neuer.

```bash
npm install
cp .env.example .env
npm run dev             # Bot und API auf Port 3000
npm run dev:dashboard   # Dashboard auf Port 5173
npm run typecheck
npm test                # Unit-Tests (node:test)
npm run lint            # Biome: Lint und Formatierung prüfen
npm run format          # Formatierung und sichere Lint-Funde beheben
npm run build
```

Fehlt nach `npm install` die Verschlüsselungs-Bibliothek, lädt dieser Befehl sie herunter:

```bash
node node_modules/@matrix-org/matrix-sdk-crypto-nodejs/download-lib.js
```

| Ordner | Inhalt |
|---|---|
| `apps/bot` | Bot und API |
| `apps/dashboard` | Dashboard (React) |
| `packages/shared` | Gemeinsame Typen und Validierung |

## Lizenz

[Apache License 2.0](LICENSE)
