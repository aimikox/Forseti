<p align="center"><img src="apps/dashboard/public/logo-192.png" alt="Forseti logo" width="128" height="128"></p>

# Forseti

Moderation and community bot for Matrix, with a web dashboard. Self-hosted, built for Synapse, runs in Docker.

Version 1.4.0 · [Changelog](CHANGELOG.md) · [Deutsch](README.de.md)

**Support space: [#forsetis-support-space:mochiart.moe](https://matrix.to/#/#forsetis-support-space:mochiart.moe)**<br>
**Owner: [@aimiko:mochiart.moe](https://matrix.to/#/@aimiko:mochiart.moe)**

## Screenshots

<details>
<summary><b>Show the dashboard</b> (click to expand)</summary>

### Space

<table>
  <tr>
    <td width="50%"><b>Overview</b><br><img src="screenshots/01-overview.png" alt="Overview"></td>
    <td width="50%"><b>General settings</b><br><img src="screenshots/02-general.png" alt="General settings"></td>
  </tr>
  <tr>
    <td><b>Rooms &amp; permissions</b><br><img src="screenshots/03-rooms.png" alt="Rooms and permissions"></td>
    <td><b>Room settings</b><br><img src="screenshots/04-room-settings.png" alt="Room settings"></td>
  </tr>
  <tr>
    <td><b>Command list</b><br><img src="screenshots/05-command-list.png" alt="Command list"></td>
    <td><b>Account &amp; security</b><br><img src="screenshots/06-account-security.png" alt="Account and security"></td>
  </tr>
</table>

### Moderation

<table>
  <tr>
    <td width="50%"><b>Moderation log and manual actions</b><br><img src="screenshots/10-moderation.png" alt="Moderation"></td>
    <td width="50%"><b>Auto-moderation</b><br><img src="screenshots/11-auto-moderation.png" alt="Auto-moderation"></td>
  </tr>
  <tr>
    <td><b>Policy lists</b><br><img src="screenshots/20-policy-lists.png" alt="Policy lists"></td>
    <td><b>Subscribed lists and takedown</b><br><img src="screenshots/21-policy-takedown.png" alt="Subscribed lists and takedown"></td>
  </tr>
  <tr>
    <td colspan="2"><b>Inactivity</b><br><img src="screenshots/12-inactivity.png" alt="Inactivity"></td>
  </tr>
</table>

### Image scanner

<table>
  <tr>
    <td width="50%"><b>Status and alert room</b><br><img src="screenshots/22-image-scanner.png" alt="Image scanner"></td>
    <td width="50%"><b>Tags, actions and model</b><br><img src="screenshots/23-image-scanner-settings.png" alt="Image scanner settings"></td>
  </tr>
  <tr>
    <td colspan="2"><b>Hash blocklist</b><br><img src="screenshots/24-image-scanner-blocklist.png" alt="Hash blocklist"></td>
  </tr>
</table>

### Community

<table>
  <tr>
    <td width="50%"><b>Welcome &amp; goodbye</b><br><img src="screenshots/30-welcome.png" alt="Welcome"></td>
    <td width="50%"><b>Levels &amp; XP</b><br><img src="screenshots/31-levels.png" alt="Levels and XP"></td>
  </tr>
  <tr>
    <td><b>Tickets</b><br><img src="screenshots/32-tickets.png" alt="Tickets"></td>
    <td><b>Highlights</b><br><img src="screenshots/33-highlights.png" alt="Highlights"></td>
  </tr>
</table>

### Extras

<table>
  <tr>
    <td width="50%"><b>Polls</b><br><img src="screenshots/40-polls.png" alt="Polls"></td>
    <td width="50%"><b>Giveaways</b><br><img src="screenshots/41-giveaways.png" alt="Giveaways"></td>
  </tr>
  <tr>
    <td><b>Custom commands</b><br><img src="screenshots/43-custom-commands.png" alt="Custom commands"></td>
    <td><b>Command editor</b><br><img src="screenshots/44-custom-command-editor.png" alt="Custom command editor"></td>
  </tr>
  <tr>
    <td><b>Messages as the bot</b><br><img src="screenshots/45-messages.png" alt="Messages"></td>
    <td><b>Reminders</b><br><img src="screenshots/42-reminders.png" alt="Reminders"></td>
  </tr>
</table>

</details>

## Features

**Moderation**

- Warn, mute, kick and ban, optionally for a limited time
- Punishments apply to the whole space and all of its rooms, bans also to rooms added later
- `!redact @user` deletes all messages of a member across the space (also from the dashboard)
- Auto-moderation for spam, repeated messages, mass mentions, caps, banned words and links
- Automatic punishments after a configurable number of warnings
- One shared log room for all spaces, DM to the member concerned
- Announces new versions with @room in the log room (can be turned off under *General*)

**Policy lists** (compatible with Draupnir and Mjölnir)

- Your own ban list as a Matrix room (MSC2313, room type `m.policy`) that other bots can subscribe to
- Subscribe to the lists of other communities, new rules apply immediately
- Listed users are banned from every room of the space, also when they join later
- Listed servers are locked out with the server ACL. Your own homeserver never is.
- Wildcards (`@*:spam.example`), exceptions and hashed rules are supported
- `!takedown` shuts a room down on your homeserver: local members are removed, the room is purged and nobody from your server can join it again
- A takedown of a whole server also blocks its rooms on your homeserver, so your users can't join them
- A local whitelist comes before every list and takedown: rooms, users and servers on it are never blocked, banned or locked out

**Image scanner**

- Checks images with the WD tagger model, also in encrypted rooms
- Deletes hits and pings the server admins in a fixed alert room
- SHA-256 blocklist, known files are caught without running the model
- Can quarantine files on the whole homeserver

**Inactivity**

- Kicks members who haven't written, posted media or reacted for a set number of days
- Warning by DM beforehand, exemption list, dry run without consequences

**Rooms and permissions**

- Manage every room the bot is in from the dashboard: power levels, members, name, topic, join rules, encryption
- Create, join and leave rooms and spaces

**Dashboard**

- *Global* (applies to all spaces): homeserver overview, General, Rooms & permissions, Command list, Image scanner and Policy lists
- *Space* (only the selected space): overview, auto moderation, moderation, inactivity, community and extras. Room pickers there only show the rooms of that space
- Homeserver overview with all spaces, charts and the latest mod entries
- Change the bot's profile picture and display name right in the dashboard (click the bot in the bottom left)

**Community**

- Custom commands such as `!rules`, with images, placeholders, room invites and cooldown
- Welcome message with image, DM and invites to further rooms, plus a goodbye message
- Levels and XP with rank cards, leaderboard and rewards (room invites, power level)
- Tickets as private, encrypted rooms, with a transcript when they are closed
- Polls, giveaways, reminders
- Highlights: popular messages are reposted in a room of their own
- Post messages as the bot, save them as templates and edit them later

**Other**

- End-to-end encryption
- Dashboard in English and German, two-factor login is mandatory
- SQLite, no external database

The bot writes in English in the chat. Welcome, level, ticket and other texts can be changed in the dashboard.

## Install with Docker

You need a Linux server with Docker and the Compose plugin, and a Synapse homeserver you administer. With the image scanner turned on, the bot uses up to 1 GB of RAM.

**1. Copy the files to the server**

Put this folder on the server, for example at `/opt/forseti`, and open a shell there. All commands below are run from that folder.

**2. Create an account for the bot**

In this example the Synapse container is called `synapse`:

```bash
docker exec -it synapse register_new_matrix_user -c /data/homeserver.yaml http://localhost:8008 -u forseti --no-admin
```

Use `-a` instead of `--no-admin` to make the bot a Synapse admin. It only needs that for takedowns, for quarantining files server-wide, to lift its own rate limit and to give itself admin rights in rooms. Keep in mind that an admin account has access to the entire homeserver.

**3. Configure**

```bash
cp .env.example .env
nano .env
```

| Variable | What to enter |
|---|---|
| `MATRIX_HOMESERVER_URL` | Address of your Synapse, e.g. `https://matrix.example.com` |
| `MATRIX_USER`, `MATRIX_PASSWORD` | Login of the bot account |
| `BOT_OWNER_IDS` | Your Matrix ID, e.g. `@admin:example.com` |
| `SYNAPSE_ADMIN` | `true` if you made the bot a Synapse admin |
| `GUARD_ALERT_ROOM` | Alert room for the image scanner (can also be set later in the dashboard) |

Everything else is explained in `.env.example`. If Synapse runs on the same Docker host, the bot can join its network instead of going through the public address. There is an example at the end of `docker-compose.yml`.

**4. Start**

```bash
docker compose up -d --build
docker compose logs -f bot
```

The first build takes a few minutes. The console log is in German. When the bot is ready, it shows a line starting with `Bereit:` and the number of spaces and rooms.

**5. Set up the dashboard**

The log contains a setup code. Open `http://127.0.0.1:3000`, enter the code and choose a username, a password and two-factor authentication. Keep the backup codes somewhere safe.

The dashboard only listens on localhost. From your own computer you can reach it through an SSH tunnel (`ssh -L 3000:127.0.0.1:3000 you@server`) or set up HTTPS as described below.

**6. Invite the bot**

Invite the bot to your space and give it power level 100 in the space and in every room. It joins the public rooms of the space by itself. Private rooms need an invite. By default it only accepts invites from accounts on your own homeserver (`MATRIX_INVITES`).

### HTTPS for the dashboard

Put a reverse proxy in front of port 3000. With Caddy:

```caddy
bot.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

With nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Then set `COOKIE_SECURE=true` and `TRUST_PROXY=true` in `.env` and run `docker compose up -d`.

### Rate limit

Synapse throttles normal accounts quite a lot, so the bot answers late. With `SYNAPSE_ADMIN=true` the bot lifts its own limit on startup. Otherwise use the access token of a Synapse admin:

```bash
curl -X POST -H "Authorization: Bearer ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"messages_per_second": 0, "burst_count": 0}' \
  'http://localhost:8008/_synapse/admin/v1/users/@forseti:example.com/override_ratelimit'
```

### Updating

Stop the bot, make a backup, replace the files (keep `data` and `.env`) and rebuild:

```bash
docker compose stop bot
sudo tar czf backup-$(date +%F).tar.gz --exclude=data/models data
docker compose up -d --build
```

The database is migrated on startup. Going back to an older version only works with the backup.

Forseti checks GitHub once an hour for a new release and announces it with @room in the log room, once per version. You can turn this off in the dashboard under *General* → *Update notification*. The request to GitHub only carries the running version number.

`data` holds everything, including the keys for encrypted rooms. Without them the bot can no longer read old messages. Never run two instances with the same account or the same `data` folder.

### Lost dashboard password or 2FA

This resets the dashboard login only, nothing else:

```bash
docker compose exec -u node bot node apps/bot/scripts/reset-admin.mjs --yes
docker compose restart bot
```

## Commands

The default prefix is `!` and can be changed in the dashboard. Mentioning the bot works as a prefix too. Durations are written as `30s`, `10m`, `2h`, `1d` or `1w`.

A moderator is anyone with power level 50 or higher in the space. You can change the level and add individual accounts under *General*. Both apply to all spaces. Bot admins are the accounts in `BOT_OWNER_IDS` plus the ones you add under *Policy lists*.

<details>
<summary><b>All chat commands</b> (click to expand)</summary>

#### General

| Command | Who | Description |
|---|---|---|
| `!help [command]` | everyone | List of commands, or details about one command |
| `!ping` | everyone | Checks whether the bot responds |
| `!avatar [@user]` | everyone | Shows a member's avatar |
| `!spaceinfo` | everyone | Information about the space |
| `!roominfo` | everyone | Information about the current room |
| `!mods` | everyone | Shows who the moderators are |

#### Moderation

| Command | Who | Description |
|---|---|---|
| `!warn @user [reason]` | mods | Warns a member |
| `!mute @user <duration> [reason]` | mods | Mutes a member in all rooms of the space |
| `!unmute @user [reason]` | mods | Lifts a mute |
| `!kick @user [reason]` | mods | Kicks a member from all rooms of the space |
| `!ban @user [duration] [reason]` | mods | Bans a member, permanently or for a set time |
| `!unban @user [reason]` | mods | Lifts a ban |
| `!warnings @user` | mods | Shows a member's moderation history |
| `!delwarn <case>` | mods | Removes a single warning |
| `!clearwarns @user` | mods | Removes all warnings of a member |
| `!del <count> [@user]` | mods | Deletes the latest messages in the room (max. 500), optionally only those of one member |
| `!redact @user [max per room] [#room]` | mods | Deletes a member's messages in every room of the space, or in one room |
| `!redact <message link>` | mods | Deletes a single message |

#### Rooms and permissions

| Command | Who | Description |
|---|---|---|
| `!power [@user] [level] [here]` | mods | Shows or sets a power level in the whole space, or only in this room with `here` |
| `!invite @user [#room]` | mods | Invites someone to this room or another one |
| `!name <name>` | mods | Renames the room |
| `!topic <text>` | mods | Changes the room topic |
| `!pin [message link]` | mods | Pins a message (reply to it or give a link) |
| `!unpin [message link]` | mods | Unpins a message |

#### Policy lists

| Command | Who | Description |
|---|---|---|
| `!policy list` | bot admins | Shows your list and the subscribed ones |
| `!policy ban <entity> [reason]` | bot admins | Adds a ban rule for a user, room or server (wildcards allowed) |
| `!policy allow <entity>` | bot admins | Adds an exception |
| `!policy unban <entity>` | bot admins | Removes the rules for an entity and lifts the bans they caused |
| `!policy watch <room>` | bot admins | Subscribes to another list (alias, room ID or matrix.to link) |
| `!policy unwatch <room>` | bot admins | Ends a subscription |
| `!policy create <name> [#alias] [shortcode]` | bot admins | Creates your own list |
| `!policy sync` | bot admins | Applies all rules right away |
| `!takedown <room \| @user \| server> [reason]` | bot admins | Shuts down a room on your homeserver, bans a user through your list, or blocks a whole server (server ACL plus all of its rooms on your homeserver). Asks for confirmation. |
| `!takedown confirm` / `!takedown cancel` | bot admins | Confirms or cancels within 2 minutes |
| `!untakedown <room \| @user \| server>` | bot admins | Lifts a takedown. Purged messages do not come back. |
| `!whitelist [list]` | bot admins | Shows the whitelist |
| `!whitelist add <room \| @user \| server> [note]` | bot admins | Puts an entry on the whitelist and lifts what the bot already blocked because of it |
| `!whitelist remove <entry>` | bot admins | Takes an entry off the whitelist, the rules apply to it again |

#### Levels

| Command | Who | Description |
|---|---|---|
| `!rank [@user]` | everyone | Rank card |
| `!leader [page]` | everyone | Leaderboard |
| `!setlevel @user <level>` | mods | Sets a member's level |
| `!givexp @user <XP>` | mods | Gives XP, or takes it away with a negative number |

#### Tickets

| Command | Who | Description |
|---|---|---|
| `!ticket` | everyone | Opens a support ticket |
| `!close` | ticket opener, team | Closes the current ticket |
| `!tadd @user` | team | Adds someone to the ticket |
| `!tremove @user` | team | Removes someone from the ticket |
| `!ticketpanel` | mods | Posts the ticket panel in the configured room |

#### Polls and giveaways

| Command | Who | Description |
|---|---|---|
| `!poll [duration] question \| option 1 \| option 2 …` | mods, or everyone if enabled | Starts a poll |
| `!endpoll <message link>` | mods | Ends a poll now (or reply to it) |
| `!giveaway <duration> <winners> <prize>` | mods | Starts a giveaway |
| `!gend <message link>` | mods | Ends a giveaway now (or reply to it) |
| `!greroll <message link> [count]` | mods | Draws new winners |

#### Reminders

| Command | Who | Description |
|---|---|---|
| `!remind <duration> <text>` | everyone | Reminds you after the given time |
| `!reminders` | everyone | Lists your open reminders |
| `!delreminder <no.>` | everyone | Deletes one of your reminders |

Aliases: `!commands` (help), `!av` (avatar), `!space` and `!serverinfo` (spaceinfo), `!team` (mods), `!timeout` / `!untimeout` (mute / unmute), `!infractions` (warnings), `!unwarn` (delwarn), `!purge` and `!clear` (del), `!purgeuser` (redact), `!rename` (name), `!powerlevel` (power), `!policies` and `!banlist` (policy), `!allowlist` (whitelist), `!level` and `!xp` (rank), `!leaderboard`, `!levels`, `!top` and `!lb` (leader), `!addxp` (givexp), `!new` (ticket), `!gstart` (giveaway), `!reminder` (remind), `!unremind` (delreminder).

Custom commands you create in the dashboard are listed in `!help` too.

</details>

Placeholders for your own texts: `{user}`, `{user.name}`, `{server}`, `{memberCount}`, `{channel}`, `{level}`, `{args}`, `{target}`, `{random:a|b|c}`, `{range:1-100}`. The dashboard shows which ones work in each text field.

## Image scanner

1. Create a private room and invite the bot and all server admins.
2. Enter its room ID as `GUARD_ALERT_ROOM` in `.env`, or in the dashboard under *Image scanner*.
3. Choose who gets pinged. If you leave it empty, it's the `BOT_OWNER_IDS`.
4. Click *Send test alert*.
5. Turn the scanner on for the space. The first time, it downloads the model (about 470 MB) from Hugging Face.

To have link previews checked as well, `url_preview_enabled: true` must be set in Synapse.

The model was trained on anime and illustrations. It is not reliable on real photos, videos are not checked at all, and false positives happen. A human should look at every report. If you suspect illegal content, don't download or forward the file. Report the case to the authorities or a hotline in your country.

If Synapse fails to quarantine a file (HTTP 500), the bot deletes files from your own homeserver instead. Files from other servers stay reachable in that case, and the report says so.

## Policy lists

A policy list is a Matrix room whose state events hold rules: ban, takedown or exception, for users, rooms or servers. Forseti reads and writes the same format as Draupnir and Mjölnir.

1. Create your own list under *Policy lists*, or with `!policy create My list #banlist`. Other bots subscribe to it by alias or room ID: `!draupnir watch #banlist:example.com` in Draupnir, `!mjolnir watch #banlist:example.com` in Mjölnir.
2. To subscribe to someone else's list, enter its alias, room ID or matrix.to link. The bot joins the room.
3. Turn policy lists on and choose whether listed users get banned and listed servers locked out. This applies to all spaces.

The bot needs the right to ban and to send `m.room.server_acl` in your rooms (power level 100 covers both). Bot admins and the bot itself are never banned, your own homeserver is never locked out. When you remove a rule from your own list, the bot lifts the bans it placed because of it.

**Takedown**

For rooms with illegal content, including rooms on other servers: `!takedown #room:example.org reason`, then `!takedown confirm` within 2 minutes. Synapse removes all members from your server, deletes the room from its database and blocks any new join. This needs `SYNAPSE_ADMIN=true`. The rule for a room is published in your list as a SHA-256 hash, so other bots can match the room but people reading the list can't tell which room it is. You can turn that off under *More settings*.

Takedowns of users and servers are always published readable, and additionally as a ban (`m.ban`). This way every bot following your list adopts them: Draupnir applies the takedown, Mjölnir, which knows neither takedowns nor hashes, applies the ban. Rules published as a hash by older versions are converted automatically.

`!untakedown` only lifts the block. Purged content is gone. Takedowns from subscribed lists are only applied if you turn that on under *More settings*, and never for rooms of your own spaces.

**Takedown of a server**

`!takedown example.org` locks the server out of your rooms via server ACL and blocks its rooms on your homeserver: every room in its public room directory, and every room your homeserver knows that was created there or has its alias there. Local members of those rooms are removed and the rooms are purged. As long as the takedown is in place, the bot keeps watching that server: it reads its public room directory again every 6 hours and blocks rooms that were added since, and it checks the rooms your homeserver knows every 30 seconds, so someone who joins an unlisted room of that server is removed within about half a minute. Takedowns of single rooms are not checked again, as there is nothing new to find there. `!untakedown example.org` unblocks all of them again. This needs `SYNAPSE_ADMIN=true`; rooms of your own spaces are never blocked.

**Whitelist**

The whitelist is checked before everything else: rooms, users and servers on it are never blocked, banned or locked out, whatever a policy list or a takedown says. That way you can take down a whole server and still keep one of its rooms open: `!whitelist add !room:example.org`, or under *Policy lists* in the dashboard. Users and servers can have wildcards (`*.example.org`), rooms are stored by room ID (an alias is resolved when you add it).

When you add an entry, the bot lifts what it already blocked because of it: it unblocks the room, takes it out of the server takedown, lifts takedowns of that user or server and the bans it placed through policy lists. Content that was already purged doesn't come back. A takedown of something on the whitelist is refused. Wildcard server rules that would hit a whitelisted server are left out of the server ACL, because an ACL can't express exceptions.

The whitelist is local and is not published in your policy list. Exceptions (`!policy allow`) in a list still work too. When you remove an entry, the rules apply to it again right away.

## Inactivity

The bot has to be in every room of the space, otherwise it misses activity. Click *Check now* before you turn it on: the list shows who would be affected, without anything happening. Moderators are always exempt. Add other bots and bridges yourself, e.g. `@telegram_*:example.com`.

Reading doesn't count as activity. Only the time of the last activity is stored, no content.

## Troubleshooting

| Problem | Solution |
|---|---|
| Log says the login was rejected | Check the credentials. Put passwords containing `$` or `#` in single quotes. |
| Bot doesn't accept the invite | Check `MATRIX_INVITES` |
| A room is missing in the dashboard | The bot isn't in that room. Invite it or join it under *Rooms & permissions*. |
| "missing bot permission?" | Give the bot power level 100 in that room |
| Bot answers late | Lift the rate limit, see above |
| No answer in an encrypted room | The bot can't read messages from before it joined. Send the command again. |
| Policy list: "Bot may not write" | Give the bot at least power level 50 in the list |
| Server ACL isn't set | The bot needs the right to send `m.room.server_acl`, usually power level 100 |
| Quarantine fails with error 500 | A Synapse problem, check the Synapse log. With workers on 1.152 or newer, check `quarantined_media_changes` under `stream_writers`. |

## Development

Node.js 24 or newer.

```bash
npm install
cp .env.example .env
npm run dev             # bot and API on port 3000
npm run dev:dashboard   # dashboard on port 5173
npm run typecheck
npm test                # unit tests (node:test)
npm run lint            # Biome: lint and format check
npm run format          # fix formatting and safe lint findings
npm run build
```

If the encryption library is missing after `npm install`, download it with:

```bash
node node_modules/@matrix-org/matrix-sdk-crypto-nodejs/download-lib.js
```

| Folder | Contents |
|---|---|
| `apps/bot` | Bot and API |
| `apps/dashboard` | Dashboard (React) |
| `packages/shared` | Shared types and validation |

## License

[Apache License 2.0](LICENSE)
