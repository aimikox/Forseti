# Changelog

All notable changes to Forseti. Versions follow [semantic versioning](https://semver.org/).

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

[1.1.2]: https://github.com/aimikox/Forseti/releases/tag/v1.1.2
[1.1.1]: https://github.com/aimikox/Forseti/releases/tag/v1.1.1
[1.1.0]: https://github.com/aimikox/Forseti/releases/tag/v1.1.0
