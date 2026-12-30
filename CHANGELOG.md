# Changelog

All notable changes are recorded here.

## Unreleased

_Nothing yet._

## 0.17.5 - 2026-12-30

- Made container deployments faster. A release no longer reinstalls every npm package just because the version number changed, and the bot container starts as soon as `server` is up instead of waiting for a health check every five seconds. Only an update that changes dependencies still takes a full install. **The compose files now need Docker Engine 25 or newer** and Docker Compose 2.20.2 or newer. Portainer uses its own copy of Compose, so update an old Portainer too. Check `docker version` on the host before updating. The first deployment after updating rebuilds everything once.

## 0.17.4 - 2026-12-30

- Removed the **Session started** / **Session ended** messages from staff chat, along with their **More info** button and the staff chat channel setting on the **Session tracking** page of `/config`. The session record in the logs channel is unchanged. Announcements still up when you update are taken down once the bot connects. Nothing to do when updating.

## 0.17.3 - 2026-12-30

- People who are no longer staff now have all their session data deleted for good: sessions from every year, badges, and their messages in the logs and staff chat channels. The bot checks hourly and deletes somebody once their group rank is below `ROBLOX_MIN_RANK` (or they left the group) **and** their Discord roles no longer give Staff access, both for 24 hours. Before this, somebody who left was never deleted, because the game does not report them. **Check that the Staff, Admin and Manager roles in `/config` are right before updating**: the first removals can come a day later, and they cannot be undone. Command logs are not affected. Adds a database migration.
- Sessions are now kept for good instead of being deleted after a year, so badges and later features can use every year. Sessions under a minute are still dropped, and people who are no longer staff are deleted as described below. Session records in the logs channel also stay up instead of coming down after a year.
- Discord now only shows the current calendar year. `/session view` lists this year's sessions, `/profile` shows **This year** instead of **Past 12 months**, `/leaderboard` never reaches back past January 1, and a session record's **Previous session** says `None in 2027` when there was none that year. Badges and badge hours still count every year.
- Redesigned the DMs the store-owners portal sends. The portal can now add fields (store, version, reason) and an **Open in portal** button, and `POST /internal/notify` answers with the recipient's Discord name so the portal can log who each DM went to. Everything new is optional, so the current portal keeps working. Deploy this before the redesigned portal, or its DMs arrive without those details.
- `GET /internal/verified-members` now answers `503` with `discord_not_ready` when Discord or the bot is unavailable. Before this it answered an empty list, which the portal could not tell from a server with no verified members, and a failed lookup kept that empty list for 5 minutes. Check that the portal handles the `503` before updating.

## 0.17.2 - 2026-12-14

- Tracked posts now get the forum's `Bug` or `Suggestion` tag, matched in any letter case: new posts, whether made from a Taiga card or by a member, straight away, and existing ones, including those made before this update, on the next reconcile. Tags already on a post are never removed, and each post is tagged only once, so add both tags to the forums before updating.
- Added a task list to forum posts. Once a tracked card has a task, its post shows one `Tasks (done/total)` message with each task and its status, and the bot edits that message as tasks change and removes it when the last task goes. The first reconcile after updating adds it to every tracked post whose card has tasks, so task titles become visible in the forum.

## 0.17.1 - 2026-12-14

- Added forum posts for Taiga cards. A card tagged `bug` or `suggestion` (in any letter case) in `Suggested`, `Planned`, `In progress`, or `Done` now gets a post in the matching forum, with the column's tags and the card's description, no link to Taiga, and mentions that ping nobody. Cards in `In game`, untagged cards, and cards with both tags are skipped. A card is posted when it is tagged, and tagged cards already on the board are picked up by the next reconcile, so the first one after updating can post many at once. Deleting one of these posts deletes its card, as with any tracked post.
- Comments on a tracked Taiga card are now copied into its forum post with the commenter's name and no link to Taiga, reopening an archived post briefly if needed. Comments already on tracked and newly posted cards are copied too, each only once, so anything private written on those cards becomes visible in the forum. Later edits and deletions are not copied.
- The bot now needs **Send Messages** (to create posts) and **Send Messages in Threads** in both Taiga forums.

## 0.17.0 - 2026-11-05

- Split the work between the two containers by what each one is for. `server` now owns PostgreSQL and every integration: the Roblox API, command logs, the Taiga webhook and board, the portal endpoints, Bloxlink, and every scheduled job. `bot` holds the Discord gateway and nothing else. It has no database connection and no Discord-unrelated secrets, and it gets everything it shows from `server`. `server` has no Discord token; it asks `bot` to post, edit and DM.
- `server` now answers every external URL itself instead of forwarding command runs, the Taiga webhook and the portal endpoints to `bot`. While `bot` is down, command runs and Taiga changes are still recorded, and Discord catches up when it reconnects: queued session message removals, live sessions, and a Taiga reconcile. Previously those requests failed with `bot_unavailable`.
- Merged `compose.shared-db.yml` into [`compose.portainer.yml`](compose.portainer.yml), which now always uses the shared PostgreSQL. Only `server` joins the `shared-db` network, and each container gets only the settings it needs. For a stack with its own database, use [`compose.yml`](compose.yml). Redeploying an existing Portainer stack needs the additional compose path removed. `bot` now needs `SERVER_INTERNAL_URL`, which both compose files set.

## 0.16.2 - 2026-11-05

- Made every log line say what the bot actually did. A slash command, button, menu or form now leaves one line when it finishes, naming what was asked and what came of it — `/profile → sent the profile card for zdenek99000  shifts=42 pastYear=31h12m badges=4  1.3s` instead of a bare `/profile` — including the options it was run with. When the bot says no, the line gives the reason the person was shown (`/session active → refused: You have no active session right now`), and a failure carries its error. `/config` changes name the page and what was chosen, and the command-access menus on server panels say whose access moved.
- Logged the Discord messages the bot sends: posting a session record or shift announcement, updating an announcement when the shift ends, reposting one somebody deleted, posting a command run to its server's thread, and closing a server panel. The edits a live session gets every minute stay at `debug`.
- Made every HTTP request line say what the endpoint did with it — `1 join; 1 shift changed`, `stored 1 command run`, `no active command blocks`, `wrong ingestion secret`. The traffic game servers send on a timer — heartbeats that changed nothing, rosters, the command-block poll, and requests the API half only forwards to the bot — is now logged at `debug`, so the default output is no longer a line every few seconds per server.
- Cut the requests the Adonis plugin sends. A server with no staff in it no longer polls for command blocks every 15 seconds; a staff member arriving is checked within a couple of seconds instead. A server whose panel is closed or gone, or that reports while command logs are off, stops sending its roster every minute until its next logged command. The bot now answers a closed panel's roster with `ignored`. Reinstall [`roblox/adonis/Server-CommandLogs.lua`](roblox/adonis/Server-CommandLogs.lua) in every place.
- Halved the Discord calls behind every session message refresh by editing the message by its ID instead of fetching it first.
- Stopped the bot re-editing every session record of the past year each time it starts. The startup pass now covers live sessions, announcements still up, and finished records whose session changed in the last 7 days — which is every record that could have changed while the bot was down — and says how many it brought up to date. A record older than that keeps the layout it was posted with after an update.

## 0.16.1 - 2026-11-04

- Badges now count from each member's first tracked shift instead of from launch day. Every shift since tracking began earns hours, and every month since then is ranked for **Staff of the month** and **Top 3**, so the first badge pass after deploying hands out what people have already earned. Each member gets one DM listing their new badges together. A month that the one-year session retention has started deleting is never ranked, so nobody wins on part of their time.
- Gave the `/profile` card a banner: the My Lifts – Elevators doors logo and the game's name in bold, spaced lettering, beside a row of lift shafts with cars stopped at different floors.
- The rank under a member's name on `/profile` is now filled with their Discord role colour — green for Managers and the Owner, purple for Supervisors, orange for Lift Engineers and Surfers, blue for Trainee Surfers — and shows the rank name without its number.
- Removed the `@username · Discord` label from the `/profile` card, and its badge heading now reads **Since first shift** with the month the member was first tracked.

## 0.16.0 - 2026-11-04

- Added badges. Members earn 10, 50, 150, 500, and 1000 hours badges from active time on shift, **Staff of the month** and **Top 3** for each finished month on the leaderboard, and **Veteran** after a year on the team. Everything except Veteran counts from launch day, and the bot DMs the member when they earn one.
- Added `/profile [user]`, which posts an image card with the member's Roblox avatar and rank, their shift stats for the past 12 months, every badge, and their progress to the next hours badge. Each badge has its own picture: the hours badges climb as rank insignia, from one chevron to three chevrons under three stars, and the leaderboard and Veteran badges show a starred calendar month, a podium of lifts, and a shield.
- Added `/badges`, a private guide to every badge, how to earn it, and how close you are.
- The low-rank purge now also removes the member's badges.

## 0.15.9 - 2026-11-04

- Rebuilt the add and edit session forms so they are hard to get wrong. The day is picked from a menu of the last 25 days, start and end are plain times (`14:30`, `1430`, `2:30pm` all work, and an end before the start means past midnight), and inactive time is optional. Active time is no longer typed: it is whatever the rest leaves, so the parts always add up. When something is still wrong, the error says which field and offers **Fix and resubmit**, which reopens the form with everything already filled in. Sessions older than 25 days can still be edited, but not added, and a session a day or longer can only be removed.

## 0.15.8 - 2026-11-04

- Removed **All time** from `/leaderboard`; sessions are only kept for a year, so it was the same as a rolling year.
- A leaderboard period no longer starts before the first recorded session, so **This year** shows when tracking actually began instead of Jan 1.
- Every leaderboard period now reads as a date range, e.g. `Nov 1 – Nov 30, 2026` for a month instead of `November 2026`.
- The leaderboard only shows **Previous** and **Next** when there is more than one page.

## 0.15.7 - 2026-11-04

- Folded `/session manage` and `/session add` into `/session view`. Admins get a menu there to edit or remove a completed session, which opens a private panel, and an **Add session** button that also works for a member who has no sessions yet.
- `/help`, `/session active`, and `/session view` now answer in the channel, with controls only the caller can use. Manager commands and errors stay private.
- Removed the **Close** buttons from session history and the session manage panel, and added one under the last message of `/verification status` that takes the whole dashboard down.
- Removed the explanatory text from every `/config` page, and added a health check to the session tracking page: missing or unreachable channels, and live sessions the sweep left open past their deadline.
- Releases now run on GitHub: **Actions → Release → Run workflow**. The local `npm run release` helper is gone.
- Rewrote the README as a short setup guide.

## 0.15.6 - 2026-09-21

- Stopped opening a command-log panel for every running server. A server now gets its panel and thread only once the bot has logged a command run in it — lookup-only commands such as `:cmds` do not count — and until then the Roblox plugin reports nothing about that server at all, so the channel lists only servers where staff actually did something. The bot ignores rosters from servers without a panel, which also covers places still running the old plugin. A sweep deletes the panels and threads left behind by the old rule, judging only servers young enough that their records cannot have been cleaned up yet; deleting a thread needs **Manage Threads** in the log channel, and without it only the panel goes. Reinstall [`roblox/adonis/Server-CommandLogs.lua`](roblox/adonis/Server-CommandLogs.lua) in every place.

## 0.15.5 - 2026-09-20

- Joined the command logs to the session tracking, so the two records of the same shift read against each other. A session's log message and its **More info** reply now carry a **Commands** section — how many Adonis commands were run during that shift, the worst risk any of them carried, and the ones run most often. A command record says how far into their shift it was run, or that it was run off shift, measured against the instant the command happened rather than against now. A server panel marks who inside it is on shift and for how long. Neither side claims to know more than it does: somebody the session tracker has never seen gets no shift line rather than being called off shift, and a shift old enough for its command records to have been cleaned up shows no Commands section instead of a zero.

## 0.15.4 - 2026-09-20

- Fixed staff showing as `Creators · Not in group` on a server panel. The plugin asked Adonis for the group rank, which answers from a cache that is not always warm when the first roster goes out, and the failure was then printed as though it were the rank's name. Ranks are now read from Roblox directly, a rank that once resolved survives a later failed lookup, and an unknown rank shows the Adonis tier alone instead of a phrase standing in for a rank.

## 0.15.3 - 2026-09-20

- Dropped the server and job ID fields from the command records. The panel the thread hangs off states both once, so every record underneath was repeating it.
- Moved the command log's controls out of the individual records and onto a panel per Roblox server. The log channel is now a board of the servers running right now: each one has a message listing the staff inside it and the tier they hold, with **Join server** and menus for taking somebody's command access away or giving it back, and the thread hanging off that message holds that server's command records. The records themselves carry no buttons any more — the same two under every one of them read as clutter and invited acting on a command from minutes ago rather than on the server as it is now. Every press leaves a line in the thread saying who moved whose access. The Roblox plugin now reports who is in the server every minute; a server that stops reporting has its panel closed after five minutes. Reinstall [`roblox/adonis/Server-CommandLogs.lua`](roblox/adonis/Server-CommandLogs.lua) in every place.
- Trimmed the command log embed's footer to just the time the command ran. The command name was already the title and the place ID is on the thread's own header, so `kill · kill · place 5228421097` said nothing twice.

## 0.15.2 - 2026-09-20

- Added a **Restore access** button to the command log embeds. While somebody's command access is disabled, that button replaces **Disable access 15m** and gives access back early; it takes a Manager whatever tier the original run was, because handing access back overrules whoever took it away. The embed keeps the record that access was disabled and names who lifted it.

## 0.15.1 - 2026-09-20

- Counted group rank 255, the group owner, as a Manager in the command-log staff ladder. Adonis never lists that rank because the game gives the owner everything through `IsPlaceOwner`, so without it the owner could not press **Disable access 15m** on anything.

## 0.15.0 - 2026-09-20

- Added Adonis command logging. Every command staff run is posted to Discord as its own embed, in a thread named after the Roblox server it ran in, carrying the command, who ran it, their rank and Adonis level, the risk, the server type and population, the job ID, and whoever it was run on. Risk is read from the permission level the command demands rather than from a list somebody has to maintain. Each embed offers a link straight into that server and a **Disable access 15m** button that takes the runner's command access away everywhere for fifteen minutes; pressing it needs one staff tier above the run, resolved through Bloxlink and the group rank. Private and reserved servers are never read, Studio playtests are logged while the switch on the new **Command logs** page of `/config` is on, and lookup-only commands such as `:cmds` are dropped. Install [`roblox/adonis/Server-CommandLogs.lua`](roblox/adonis/Server-CommandLogs.lua) into `Adonis_Loader → Config → Plugins` in every place.

## 0.14.3 - 2026-09-11

- Fixed a session being announced twice. Three things refresh a session's Discord messages independently — the stale-session sweep, the periodic refresh, and the presence endpoint — and two of them arriving together both saw "this shift has no message yet" and both posted one. Only one of the two was ever edited again, so the other stayed in the channel frozen as **Active** next to the same shift showing as **Ended**. Refreshes for one session now queue behind each other, and a message that loses the race is deleted instead of left behind.
- Rebuilt the logs. Every line is now date and time, level, category, who it is about, then a plain sentence: `2026-09-11 16:50:31  INFO   session   wolfik11111111    Session ended  total=19m19s  active=19m19s`. Shifts starting, ending, and going idle are logged by name, as are the commands staff run.
- Stopped the logs drowning in noise. The `/health` and `/ready` probes Docker polls every 15 seconds are no longer logged unless they fail or go slow, heartbeat batches that changed nothing are silent, and a scheduled job only says something when it actually did something. `LOG_LEVEL=debug` brings all of it back, and `LOG_FORMAT=json` switches to one object per line for a log shipper.
- Split the deployment into three containers — `server`, `bot`, and `db`. `server` stays the only published port and keeps every external URL the same: it answers the Roblox ingestion API itself and passes the endpoints that need Discord through to `bot`, which holds the gateway and runs the scheduled jobs. Migrations run in `server` alone, so the two can never race each other. Set `INTERNAL_SECRET` before deploying; a single-container deployment still works with `APP_ROLE=all`.

## 0.14.2 - 2026-09-10

- Made the staff chat shift announcement temporary: five minutes after a shift ends, or after a running shift is removed, the bot deletes its announcement so the channel does not fill up with finished shifts. The full record in the session logs channel is untouched. Announcements already sitting in the staff chat from earlier shifts are cleared on the first run after this update.
- Gave every `/config` page one shared set of presets for its embed, fields, buttons, and dropdowns, so pages contributed by different features look and behave the same. Each page now takes its title from its own menu entry, words an unconfigured setting the same way, and uses the same on/off switch, refresh button, and channel picker.

## 0.14.1 - 2026-09-10

- Restored the session-log message to its full record after v0.14.0 shortened it, and moved the shift announcement to its own message in a separately configured staff chat channel. The announcement mentions the member outside the embed, carries the `More info` button, and is edited in place when the shift ends.
- Added the staff chat channel to the session tracking page of `/config`. Leaving it unset switches announcements off without affecting the session logs.

## 0.14.0 - 2026-09-10

- Moved clickable verification member names from embed field titles into field values, where Discord renders Markdown links instead of showing their bracket syntax literally.
- Merged every server setting into one `/config` panel with a page per feature, and removed the separate `/taiga` command. Features now contribute settings pages through the `Feature.configSections` contract.
- Added a full role permission editor to `/config`: roles listed by the level they grant, with granting, changing, and revoking per role.
- Added `/help`, built from the features actually composed, marking which commands the caller's roles allow.
- Made `/session active` list every session running right now when no member is named; naming a member still shows that session in full.
- Rebuilt the published session message: the member is mentioned outside the embed, the embed announces the shift compactly, and a `More info` button replies privately with the full breakdown. The same message is still edited in place until the shift ends.
- Renamed the completed session message's `Last time played` field to `Previous session`.
- Replaced the grey embed colour on leaderboards, histories, and finished sessions with the server's main colour.
- Removed the reconnect grace period. A departure, shutdown, or stale heartbeat now ends the session at that instant, and a later join starts a new one. `RECONNECT_GRACE_SECONDS` is gone; sessions an older build left reconnecting are closed by the sweep.
- Made the release helper verify the branch, remote, tag, and changelog before cutting a release, run the test suite first, promote the `Unreleased` changelog section into the new version, and print recovery commands when a step fails after the version bump. Added `--dry-run`, `--skip-checks`, and `--allow-empty-changelog`.

## 0.13.3 - 2026-08-22

- Made every member display name in `/verification status` a clickable link that opens their Discord profile while keeping raw mention syntax hidden.
- Added regression coverage for clickable profile URLs across every paginated verification-status member card.

## 0.13.2 - 2026-08-22

- Fixed `/verification status` showing raw `<@user-id>` text in embed field titles by rendering each member's current server display name instead.
- Added regression coverage proving Discord IDs do not leak into the rendered dashboard while internal tracking continues to use stable IDs.

## 0.13.1 - 2026-08-21

- Redesigned `/verification status` as an emoji-rich private embed dashboard with summary metrics, reminder health, removal safeguards, a status legend, and paginated member cards for warning and kick deadlines.
- Kept status mentions non-notifying while making due removals, sent warnings, due warnings, waiting members, and newly untracked members visually distinct.

## 0.13.0 - 2026-08-21

- Added the private manager-only `/verification status` command, with a live Unverified-role member list, persisted final-warning delivery state, warning and removal deadlines, and the last and next general reminder times.
- Split large verification status lists safely across private Discord messages without pinging the listed members.
- Removed the standalone staffing demo, including its npm scripts, configuration, tests, local environment, and data-store surface.

## 0.12.0 - 2026-08-11

- Added a Discord-only Unverified-member verification feature for the configured server. It posts an `@Unverified` reminder every three days, gives members a 30-day period, sends a final individual warning on day 27, and removes members who still have the role three days later.
- Persisted verification deadlines and the reminder schedule in PostgreSQL, so restarts do not reset members' deadlines or shift the three-day cadence.
- Added the conditional Server Members gateway intent, configuration for the verification channel and Unverified role, Portainer wiring, and regression coverage for deadlines, restart cadence, warning batching, and removal safety.

## 0.11.0 - 2026-08-11

- Added rolling one-year retention for completed session and identity data, including related audit records, processed events, and published Discord message references.
- Made one minute of active plus inactive time the minimum completed session: shorter records are removed and excluded from history, yearly totals, and leaderboards.
- Made the bot's Discord custom status show `Running on vX.Y.Z` and update automatically during the release version bump.

## 0.10.0 - 2026-07-25

- Restructured the codebase into feature modules: `src/core/` (configuration, database, HTTP server, Discord client, scheduler, feature contract), `src/shared/`, and `src/features/{sessions,portal,taiga}/`. A feature now declares its own routes, commands, listeners, and jobs, and `src/index.ts` only composes them.
- Added the Taiga board integration. New posts in the bug-report and suggestion forums become cards in the `Suggested` column; moving a card retags its post (`New` → `Approved` + `In progress` → `Approved`), reaching `In game` archives it, and deleting a card in any other column marks the post `Declined` and archives it. Deleting a forum post deletes its card. Every change, plus epic activity, is announced in a notifications channel. Configure it with the new `/taiga` panel; enabling it never back-fills existing posts.
- Taiga updates arrive over a signature-verified webhook at `POST /v1/taiga/webhook`, with a periodic reconcile sweep that repairs anything a missed delivery dropped. The sweep only treats cards as deleted when the whole board was read, so a failed API call cannot decline every post at once.
- The Taiga sync owns only the four board-state forum tags; a forum's own `Bug`/`Suggestion` category tag and any tag staff add by hand survive a column change.
- Discord message intents are privileged, so they are requested only when Taiga is configured. Without Taiga credentials the feature registers nothing at all.
- Fixed a malformed presence payload answering `500` instead of `400`: a non-numeric Roblox ID threw inside the Zod transform rather than failing validation.
- Fixed `npm start`, which pointed at `dist/index.js` instead of the emitted `dist/src/index.js`.

## 0.9.11 - 2026-07-19

- Limited a public command's controls to the member who ran it, and disabled them after 15 minutes of inactivity.

## 0.9.10 - 2026-07-19

- Cached and coalesced uncached Discord-to-Roblox Bloxlink lookups, preventing repeated concurrent calls for the same Discord member.

## 0.9.9 - 2026-07-19

- Resolved the Roblox username from Roblox's user API when Bloxlink returns only a numeric Roblox ID, so portal owner labels no longer fall back to `Roblox <id>`.

## 0.9.8 - 2026-07-19

- Added `POST /internal/notify`, an authenticated internal endpoint that lets the companion store-owners portal send Discord DMs through the bot's existing gateway connection. Gated by the new `SITE_NOTIFY_SECRET`; disabled when unset.
- Added a Bloxlink-verified member lookup for the portal's searchable store-owner picker, independent of game-session history.
- Portal notification messages can resolve an uploader's Roblox username through the bot's existing Bloxlink integration.

## 0.9.7 - 2026-07-13

- Updated dependencies: Fastify rate-limit 11, Zod 4, TypeScript 7, Vitest 4, and `@types/node` 26.
- Migrated to Prisma 7: the connection URL now lives in `prisma.config.ts`, the client connects through the `@prisma/adapter-pg` driver adapter, and `DATABASE_URL` is loaded from `.env` at runtime for local development.
- Bumped the release workflow to `actions/checkout@v5` and `actions/setup-node@v5` to clear the Node 20 deprecation warning.

## 0.9.6 - 2026-07-13

- Added `/session active [user]` so staff can see their own live session; viewing another member's still requires Admin.
- Kept a shift running when a player hops to another server, updating the tracked server id instead of ending the session on the old server's leave/shutdown.
- Stopped tracking Studio playtests and private (VIP or reserved) servers entirely.
- Deferred slow commands (`/session active`, `/session view`, `/leaderboard`) so Bloxlink and reporting lookups no longer blow past Discord's reply window, and hardened the interaction error handler so a failed error reply can't crash the bot.
- Clarified the `/session active` messaging so a Bloxlink-verified member who simply has no tracked session no longer sees a misleading "no linked Roblox identity" error.

## 0.9.5 - 2026-07-13

- Fixed the weekly leaderboard being labeled with the full month name (for example "July 2026") instead of the actual date range.

## 0.9.4 - 2026-07-12

- Fixed "Error: Invalid permission level"

## 0.9.3 - 2026-07-12

- Removed environment-based Discord session-channel and permission-role configuration.
- Made Discord server administrators responsible for initial logs-channel and role setup through `/config`, with settings stored in PostgreSQL.

## 0.9.2 - 2026-07-11

- Replaced the Discord configuration subcommands with a single interactive `/config` interface that applies updates automatically.
- Synchronized guild commands at startup and during command deployment, including removal of stale global commands.
- Hardened session lifecycle concurrency, health/readiness handling, processed-event retention, and Roblox event delivery behavior.
- Added coverage for the updated commands and runtime safeguards, plus repository-wide and mode-specific agent guidance.

## 0.9.1 - 2026-07-11

- Added configurable permission levels, tracking controls, and a runtime session-log channel.
- Made session history replies private and added close controls for private session views.
- Permanently remove a player's tracked data and session-log messages when they fall below the configured minimum rank.

## 0.9.0 - 2026-07-11

- Initial pre-1.0 release.
- Added automated GitHub releases for stable and beta tags.
