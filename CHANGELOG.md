# Changelog

All notable changes to Forseti. Versions follow [semantic versioning](https://semver.org/).

## [1.4.1] - 2026-12-17

This release is also the first chance to see the update notification from 1.4.0 at work: a bot running 1.4.0 announces it in its log room.

### Fixed

- A poll that ends without votes now says so ("Nobody voted"). Before, the bot stayed silent, so `!endpoll` looked as if it had done nothing.

### Removed

- Two API routes the dashboard never used: `GET /api/guilds/:id/rooms` (use `GET /api/rooms`) and `GET /api/auth/me` (use `GET /api/auth/state` or `GET /api/account`).

## [1.4.0] - 2026-12-17

### Added

- **Update notification.** Once an hour Forseti checks GitHub for a new release and announces it with @room in the log room, each version only once. It is on by default and can be turned off under *General* in the dashboard. Without a log room nothing is sent.
- Unit tests for policy rules, the whitelist, the order of whitelist, exceptions, takedowns and bans, the update check, and for durations, Matrix links, templates and levels (`npm test`).

### Changed

- The policy module is split into smaller parts (whitelist, takedowns, redaction), and the dashboard API routes are grouped by area. Behaviour is unchanged.
- The code is linted and formatted with [Biome](https://biomejs.dev/) (`npm run lint`, `npm run format`).
- Buttons in the dashboard have an explicit type, and progress bars are announced to screen readers.

### Fixed

- Durations with a space between number and unit, like `1 std 5 min`, were rejected.

## [1.3.0] - 2026-12-16

### Added

- **Whitelist that comes before every list and takedown.** Rooms, users and servers on it are never blocked, banned or locked out, whatever a policy list or a takedown says. You can take down a whole server and still keep one of its rooms open. Manage it with `!whitelist add|remove|list` (alias `!allowlist`) or under *Policy lists* in the dashboard. Users and servers can have wildcards, rooms are stored by room ID.
- Adding an entry lifts what Forseti already blocked because of it: the room is unblocked and taken out of the server takedown, takedowns of that user or server are lifted, and so are the bans placed through policy lists. Purged content does not come back.
- A takedown of something on the whitelist is refused. Removing an entry makes the rules apply again right away, server takedowns check their rooms again immediately.
- The whitelist is local and is not published in your policy list.

### Fixed

- Exceptions (`allow` rules) in a policy list now also protect rooms from server takedowns and from room takedowns of subscribed lists. Before, they only applied to bans and the server ACL.

## [1.2.0] - 2026-12-16

### Added

- **The dashboard separates global and per-space settings.** The sidebar has a *Global* block (applies to all spaces) and a *Space* block (only the selected space), each clearly marked. The space picker now sits directly on the *Space* block.
  - Global: homeserver overview, *General*, *Rooms & permissions*, *Command list*, *Image scanner* and *Policy lists*.
  - Per space: overview, *Auto moderation*, *Moderation*, *Inactivity*, *Welcome*, *Levels & XP*, *Tickets*, *Highlights*, *Polls*, *Giveaways*, *Reminders*, *Custom commands* and *Messages*.
- **Room pickers only show the rooms of the selected space** on per-space pages, including its sub-spaces. Global pages show all rooms of the bot, grouped by space. A room saved earlier from another space stays visible as "#room (from space)".
- **Homeserver overview:** all spaces of the bot in one table (members, rooms, messages, joins, mod entries, open tickets), combined charts, the latest mod entries from every space, plus bot status and security. Click a space to open its own overview.
- **Bot profile:** click the bot in the bottom left of the sidebar to change its profile picture (PNG, JPEG or WebP, up to 8 MB) and display name. Both apply in every room.
- *Rooms & permissions* lists all rooms of the bot, sorted by space.
- *Command list* shows in how many spaces a module is turned on.

### Changed

- *General* (prefix, moderators, log room, DMs on punishment), *Image scanner* and *Policy lists* now apply to all spaces. There is one log room for all spaces.
- On the first start after the update, Forseti takes these settings from the space where the module was turned on (the most recently saved one if there are several), otherwise from the most recently changed space. The log shows which space was used. Per-space settings stay as they are.
- The image scanner's *Scan direct messages to the bot* is now a simple switch.
- The space overview no longer shows the security status; it moved to the homeserver overview.

## [1.1.2] - 2026-12-16

### Changed

- **Your policy list can now be followed by Draupnir and Mjölnir for takedowns as well.** Takedowns of servers and users are always published readable in your list, as a takedown rule (adopted by Draupnir) and additionally as a ban rule `m.ban` (adopted by Mjölnir, which knows neither takedowns nor hashes). Before, they were published as a SHA-256 hash only, which Mjölnir ignores and Draupnir can only resolve for servers and users it has already seen itself.
- Room takedowns are still published as a hash by default, so the list does not become a signpost to illegal rooms. The setting is now called *Publish room takedowns as a hash only*. Changing it also converts the existing room rules.
- Takedown rules published as a hash by older versions are converted automatically on the next sync. Blocked rooms stay blocked.
- The dashboard shows how to subscribe to your list in Mjölnir (`!mjolnir watch`) next to Draupnir.

### Fixed

- Lifting a takedown removes the extra ban rule only if Forseti created it for the takedown. A ban you had published before stays in the list.
- Removing one rule no longer lifts a member's ban while another rule (for example a takedown and a ban for the same user) still matches.
- Lifting a takedown of a user that was published as a hash by an older version now also lifts the bans it caused.

## [1.1.1] - 2026-12-16

### Fixed

- **A takedown of a whole server now also blocks its rooms on your homeserver.** Before, `!takedown` on a server only published the policy rule and set the server ACL in your own rooms, so your users could still join rooms hosted on that server. Now, when the bot is a Synapse admin (`SYNAPSE_ADMIN=true`):
  - all rooms in the server's public room directory are blocked on your homeserver, so joining them fails right away
  - rooms your homeserver already knows that belong to that server (creator, alias or room ID) are shut down: local members are removed, the room is purged and blocked
  - new rooms are picked up every 30 seconds, the server's directory is read again every 6 hours
  - the bot's own rooms are never blocked automatically, you get a warning in the log instead
  - lifting the takedown unblocks all rooms that were blocked by it
- Server takedown rules from subscribed policy lists are applied the same way when *Apply takedowns from subscribed lists automatically* is on.
- The dashboard shows how many rooms were blocked for each server takedown.

## [1.1.0] - 2026-12-15

First public release.

- **Moderation:** warn, mute, kick and ban (also for a limited time) across the whole space, auto-moderation, log room
- **Policy lists:** your own ban list and subscriptions to other lists, compatible with Draupnir and Mjölnir (MSC2313), server ACL
- **Takedown:** `!takedown` blocks and purges a room on your homeserver, `!redact` removes a member's messages across the space
- **Image scanner:** WD tagger model and SHA-256 blocklist, also in encrypted rooms, alerts in a fixed admin room
- **Community:** welcome images, levels and rank cards, tickets, highlights, polls, giveaways, reminders, custom commands
- **Inactivity:** warns and removes members who have been inactive for a set time
- **Dashboard:** English and German, two-factor sign-in, all settings per space

[1.4.1]: https://github.com/aimikox/Forseti/releases/tag/v1.4.1
[1.4.0]: https://github.com/aimikox/Forseti/releases/tag/v1.4.0
[1.3.0]: https://github.com/aimikox/Forseti/releases/tag/v1.3.0
[1.2.0]: https://github.com/aimikox/Forseti/releases/tag/v1.2.0
[1.1.2]: https://github.com/aimikox/Forseti/releases/tag/v1.1.2
[1.1.1]: https://github.com/aimikox/Forseti/releases/tag/v1.1.1
[1.1.0]: https://github.com/aimikox/Forseti/releases/tag/v1.1.0
