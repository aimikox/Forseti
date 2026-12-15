<p align="center"><img src="apps/dashboard/public/logo-192.png" alt="" width="128" height="128"></p>

# Forseti

Moderations- und Community-Bot für Matrix mit Web-Dashboard. Selbst gehostet, gebaut für Synapse, läuft in Docker.

Version 1.1.0 · [English](README.md)

## Features

**Moderation**

- Befehle zum Verwarnen, Stummschalten, Kicken und Bannen, auf Wunsch zeitlich begrenzt
- Strafen gelten im Space und in allen seinen Räumen, Banne auch in später angelegten
- `!redact @nutzer` löscht alle Nachrichten eines Mitglieds in allen Räumen des Space, auch aus dem Dashboard
- Auto-Moderation gegen Spam, Wiederholungen, Massen-Erwähnungen, Großschreibung, verbotene Wörter und Links
- Automatische Strafen ab einer einstellbaren Zahl von Verwarnungen
- Log-Raum für alle Aktionen, DM an das betroffene Mitglied

**Policy-Listen** (kompatibel mit Draupnir und Mjölnir)

- Eigene Policy-Liste als öffentlicher Raum (MSC2313, Raumtyp `m.policy`), der andere Bots folgen können
- Policy-Listen anderer Communities abonnieren, neue Regeln gelten sofort
- Gesperrte Nutzer werden in allen Räumen des Space gebannt, auch wenn sie später beitreten
- Gesperrte Server werden per Server-ACL ausgesperrt, der eigene Homeserver nie
- Platzhalter (`@*:spam.example`), Ausnahmen und gehashte Regeln werden verstanden
- `!takedown` sperrt einen Raum auf dem eigenen Homeserver komplett (alle lokalen Mitglieder raus, Inhalt gelöscht, kein neuer Beitritt) und veröffentlicht die Regel nur als Hash

**Bild-Scanner**

- Prüft Bilder mit dem WD-Tagger, auch in verschlüsselten Räumen
- Löscht Treffer und pingt die Server-Admins in einem festen Alarm-Raum
- Blockliste per SHA-256, bekannte Dateien werden sofort erkannt
- Sperrt Dateien auf Wunsch auf dem ganzen Homeserver

**Inaktivität**

- Kickt Mitglieder, die länger als eingestellt weder schreiben noch Medien senden noch reagieren
- Vorwarnung per DM, Ausnahmeliste, Probelauf ohne Folgen

**Räume und Rechte**

- Alle Räume des Bots im Dashboard verwalten: Power-Level, Mitglieder, Name, Thema, Zutritt, Verschlüsselung
- Räume und Spaces anlegen, beitreten, verlassen

**Community**

- Eigene Befehle wie `!rules`, mit Bild, Platzhaltern, Raum-Einladungen und Abklingzeit
- Willkommensnachricht mit Bild, DM und Einladungen in weitere Räume, Abschiedsnachricht
- Level und XP mit Rangkarten, Rangliste und Belohnungen
- Tickets als private, verschlüsselte Räume, mit Transkript beim Schließen
- Umfragen, Gewinnspiele, Erinnerungen
- Highlights: beliebte Nachrichten landen in einem eigenen Raum
- Nachrichten im Namen des Bots schreiben, als Vorlage speichern und später bearbeiten

**Technik**

- Ende-zu-Ende-Verschlüsselung
- Dashboard auf Deutsch und Englisch, mit Pflicht-2FA
- SQLite, keine externe Datenbank nötig

Der Bot schreibt im Chat auf Englisch. Willkommens-, Level-, Ticket- und andere Vorlagen lassen sich im Dashboard frei ändern.

## Installation

Voraussetzungen: Docker mit Compose und ein eigener Synapse-Server.

**1. Konto für den Bot anlegen** (der Synapse-Container heißt hier `synapse`)

```bash
docker exec -it synapse register_new_matrix_user -c /data/homeserver.yaml http://localhost:8008 -u forseti --no-admin
```

Mit `-a` statt `--no-admin` wird der Bot Synapse-Admin. Das braucht er nur für Takedowns, um Dateien serverweit zu sperren, sein Nachrichten-Limit selbst aufzuheben oder sich in Räumen Admin-Rechte zu holen. So ein Konto hat Zugriff auf den ganzen Homeserver.

**2. Konfigurieren**

```bash
cp .env.example .env
```

| Variable | Bedeutung |
|---|---|
| `MATRIX_HOMESERVER_URL` | Adresse von Synapse, z. B. `https://matrix.example.com` |
| `MATRIX_USER`, `MATRIX_PASSWORD` | Zugangsdaten des Bots |
| `BOT_OWNER_IDS` | deine Matrix-ID, z. B. `@admin:example.com` |
| `GUARD_ALERT_ROOM` | Alarm-Raum für den Bild-Scanner |
| `SYNAPSE_ADMIN` | `true`, wenn der Bot Synapse-Admin ist |

Der Rest steht in der `.env.example`. Läuft Synapse auf demselben Docker-Host, kann der Bot in dessen Netzwerk. Ein Beispiel dafür ist am Ende der `docker-compose.yml`.

**3. Starten**

```bash
docker compose up -d --build
docker compose logs -f bot
```

**4. Dashboard einrichten**

Im Log steht ein Einrichtungscode. Öffne `http://127.0.0.1:3000`, gib ihn ein und lege Benutzername, Passwort und 2FA fest. Bewahre die Backup-Codes auf.

**5. Bot einladen**

Lade den Bot in deinen Space ein und gib ihm im Space und in jedem Raum Power-Level 100. Öffentlichen Räumen des Space tritt er selbst bei, in private musst du ihn einladen. Einladungen nimmt er standardmäßig nur von Konten deines eigenen Servers an (`MATRIX_INVITES`).

## Dashboard über HTTPS

Der Port ist nur lokal erreichbar. Für Zugriff von außen gehört ein Reverse-Proxy davor, zum Beispiel Caddy:

```caddy
bot.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

oder nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Danach in der `.env` `COOKIE_SECURE=true` und `TRUST_PROXY=true` setzen und `docker compose up -d` ausführen.

## Nachrichten-Limit

Synapse bremst normale Konten stark aus, der Bot reagiert dann verspätet. Mit dem Access-Token eines Admins hebst du das Limit auf:

```bash
curl -X POST -H "Authorization: Bearer ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"messages_per_second": 0, "burst_count": 0}' \
  'http://localhost:8008/_synapse/admin/v1/users/@forseti:example.com/override_ratelimit'
```

Mit `SYNAPSE_ADMIN=true` macht der Bot das beim Start selbst.

## Befehle

| Befehl | Wer | Beschreibung |
|---|---|---|
| `!help [Befehl]` | alle | Übersicht |
| `!rank [@Nutzer]`, `!leader` | alle | Rangkarte, Rangliste |
| `!ticket`, `!close` | alle | Ticket öffnen, schließen |
| `!remind 2h Text` | alle | Erinnerung |
| `!roominfo`, `!spaceinfo`, `!mods` | alle | Infos über Raum, Space und Moderatoren |
| `!warn`, `!mute 30m`, `!kick`, `!ban [1d]` | Mods | Strafen |
| `!unmute`, `!unban` | Mods | Strafen aufheben |
| `!warnings`, `!delwarn`, `!clearwarns` | Mods | Verwarnungen ansehen und löschen |
| `!del <Anzahl> [@Nutzer]` | Mods | Nachrichten löschen, höchstens 500 |
| `!redact @Nutzer [max. pro Raum] [#Raum]` | Mods | alle Nachrichten eines Mitglieds im Space löschen, oder eine per Link |
| `!policy ban\|allow\|unban <Entität> [Grund]` | Bot-Admins | Regel in der eigenen Policy-Liste setzen oder entfernen |
| `!policy watch\|unwatch <Raum>`, `!policy create <Name> [#alias]`, `!policy sync` | Bot-Admins | Listen abonnieren, eigene Liste anlegen, sofort abgleichen |
| `!takedown <Raum\|@Nutzer\|Server> [Grund]`, dann `!takedown confirm` | Bot-Admins | Takedown, siehe unten |
| `!untakedown <Raum>` | Bot-Admins | Takedown aufheben |
| `!power @Nutzer [Level] [here]` | Mods | Power-Level anzeigen oder setzen |
| `!invite @Nutzer [#Raum]` | Mods | in einen Raum einladen |
| `!name`, `!topic`, `!pin`, `!unpin` | Mods | Raum bearbeiten, Nachrichten anheften |
| `!poll [Dauer] Frage \| A \| B` | Mods (einstellbar) | Umfrage |
| `!giveaway 1d 1 Preis`, `!greroll <Link>` | Mods | Gewinnspiele |
| `!setlevel`, `!givexp` | Mods | XP anpassen |

Alle Befehle stehen im Dashboard unter *Befehlsliste*. Das Präfix ist einstellbar, statt des Präfixes geht auch eine Erwähnung des Bots. Dauern schreibst du als `30s`, `10m`, `2h`, `1d` oder `1w`.

Moderator ist, wer im Space mindestens Power-Level 50 hat. Den Wert änderst du unter *Allgemein*, dort lassen sich auch einzelne Konten eintragen. Bot-Admins sind die `BOT_OWNER_IDS` und die Konten, die du unter *Policy-Listen* einträgst.

Platzhalter für eigene Texte: `{user}`, `{user.name}`, `{server}`, `{memberCount}`, `{channel}`, `{level}`, `{args}`, `{target}`, `{random:a|b|c}`, `{range:1-100}`. Welche wo gehen, zeigt das Dashboard beim jeweiligen Textfeld.

## Bild-Scanner einrichten

1. Privaten Raum anlegen, Bot und alle Server-Admins einladen.
2. Raum-ID als `GUARD_ALERT_ROOM` in die `.env` oder im Dashboard unter *Bild-Scanner* eintragen.
3. Festlegen, wer gepingt wird. Ohne Angabe sind es die `BOT_OWNER_IDS`.
4. *Probe-Alarm senden* anklicken.
5. Scanner für den Space einschalten. Beim ersten Mal lädt er das Modell (etwa 470 MB) von Hugging Face.

Mit geladenem Modell braucht der Bot bis zu 1 GB RAM. Damit auch Link-Vorschauen geprüft werden, muss in Synapse `url_preview_enabled: true` gesetzt sein.

Das Modell wurde mit Anime und Illustrationen trainiert. Echte Fotos erkennt es nicht zuverlässig, Videos werden gar nicht geprüft, und Fehlalarme kommen vor. Jede Meldung sollte sich ein Mensch ansehen. Bei echtem Verdacht die Datei nicht herunterladen oder weiterleiten, sondern den Fall melden, z. B. bei jugendschutz.net oder der Onlinewache der Polizei.

## Policy-Listen

Eine Policy-Liste ist ein Matrix-Raum, in dem Regeln als Zustands-Events stehen: „bannen“, „Takedown“ oder „Ausnahme“, jeweils für Nutzer, Räume oder Server. Forseti liest und schreibt dasselbe Format wie Draupnir und Mjölnir.

1. Unter *Policy-Listen* eine eigene Liste anlegen (oder `!policy create Meine Liste #banlist`). Andere Bots folgen ihr über den Alias oder die Raum-ID, bei Draupnir z. B. mit `!draupnir watch #banlist:example.com`.
2. Fremde Listen abonnieren: Alias, Raum-ID oder matrix.to-Link eintragen. Der Bot tritt dem Raum bei.
3. Für jeden Space einschalten und festlegen, ob gesperrte Nutzer gebannt und gesperrte Server per ACL ausgesperrt werden.

Der Bot braucht in den Räumen das Recht, zu bannen und `m.room.server_acl` zu setzen (Power-Level 100 reicht). Bot-Admins und der Bot selbst werden nie gebannt, der eigene Homeserver nie ausgesperrt. Wird eine Regel aus der eigenen Liste entfernt, hebt der Bot die Bänne auf, die er ihretwegen verhängt hat.

**Takedown**

Für Räume mit illegalen Inhalten, auch auf fremden Servern: `!takedown #raum:example.org Grund`, dann innerhalb von 2 Minuten `!takedown confirm`. Synapse entfernt alle Mitglieder deines Servers, löscht den Raum aus der Datenbank und blockiert jeden neuen Beitritt. Das braucht `SYNAPSE_ADMIN=true`. Die Regel landet als SHA-256 in deiner Liste: Andere Bots erkennen den Raum, Leser der Liste erfahren aber nicht, welcher es ist.

Gelöschte Inhalte kommen mit `!untakedown` nicht zurück, nur die Sperre wird aufgehoben. Takedowns aus abonnierten Listen setzt der Bot nur um, wenn du das unter *Globale Einstellungen* einschaltest, und nie für Räume deiner eigenen Spaces.

## Inaktivität einrichten

Der Bot muss in allen Räumen des Space sein, sonst übersieht er Aktivität. Klicke vor dem Einschalten auf *Jetzt prüfen*: Die Liste zeigt, wen es treffen würde, ohne dass etwas passiert. Moderatoren sind immer ausgenommen. Andere Bots und Bridges trägst du selbst ein, z. B. `@telegram_*:example.com`.

Mitlesen zählt nicht als Aktivität. Gespeichert wird nur der Zeitpunkt der letzten Aktivität, kein Inhalt.

## Backup und Update

Alle Daten liegen in `./data`, auch die Schlüssel für verschlüsselte Räume. Ohne sie kann der Bot alte Nachrichten nicht mehr lesen.

```bash
docker compose stop bot
sudo tar czf backup-$(date +%F).tar.gz --exclude=data/models data
```

Danach die neuen Dateien einspielen, `data` und `.env` behalten und neu bauen:

```bash
docker compose up -d --build
```

Die Datenbank wird beim Start aktualisiert. Zurück zu einer älteren Version geht es nur mit dem Backup. Starte nie zwei Bots mit demselben Konto oder denselben Daten.

Passwort und 2FA verloren? Das setzt nur das Dashboard-Konto zurück:

```bash
docker compose exec -u node bot node apps/bot/scripts/reset-admin.mjs --yes
docker compose restart bot
```

## Probleme

| Problem | Lösung |
|---|---|
| „Anmeldung abgelehnt“ im Log | Zugangsdaten prüfen. Passwörter mit `$` oder `#` in einfache Anführungszeichen setzen. |
| Bot nimmt die Einladung nicht an | `MATRIX_INVITES` prüfen |
| Raum fehlt im Dashboard | Der Bot ist nicht im Raum. Einladen oder unter *Räume & Rechte* beitreten. |
| „fehlende Bot-Berechtigung“ | Dem Bot dort Power-Level 100 geben |
| Bot reagiert verzögert | Nachrichten-Limit aufheben, siehe oben |
| Keine Antwort im verschlüsselten Raum | Nachrichten von vor seinem Beitritt kann er nicht lesen, neu schreiben |
| Policy-Liste: „Bot darf nicht schreiben“ | Dem Bot in der Liste mindestens Power-Level 50 geben |
| Server-ACL wird nicht gesetzt | Der Bot braucht das Recht für `m.room.server_acl` (meist Power-Level 100) |
| Datei sperren endet mit Fehler 500 | Fehler in Synapse, Ursache steht im Synapse-Log. Mit Workern ab 1.152: `quarantined_media_changes` unter `stream_writers` prüfen. Dateien vom eigenen Homeserver löscht der Bot dann ersatzweise endgültig, fremde Dateien bleiben erreichbar. |

## Entwicklung

Node.js 24 oder neuer.

```bash
npm install
cp .env.example .env
npm run dev             # Bot und API auf Port 3000
npm run dev:dashboard   # Dashboard auf Port 5173
npm run typecheck
npm run build
```

Fehlt nach der Installation die Verschlüsselungs-Bibliothek, lädt dieser Befehl sie nach:

```bash
node node_modules/@matrix-org/matrix-sdk-crypto-nodejs/download-lib.js
```

| Ordner | Inhalt |
|---|---|
| `apps/bot` | Bot und API |
| `apps/dashboard` | Dashboard (React) |
| `packages/shared` | gemeinsame Typen und Validierung |

## Lizenz

[Apache License 2.0](LICENSE)
