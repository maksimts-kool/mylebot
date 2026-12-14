# Repository Guide for Coding Agents

This file is the project-specific working agreement for `mylebot`. Read it before editing code. Keep changes focused, preserve the invariants below, and use the repository as the source of truth when this guide and the implementation differ.

## What this service does

`mylebot` is a Discord bot built from independent feature modules. Its first and largest feature tracks eligible Roblox group members' play sessions in PostgreSQL and projects that state into Discord; others integrate the store-owners portal and the Taiga board.

The session data flow is:

1. [`roblox/`](roblox/) observes player presence and sends authenticated event batches.
2. [`src/features/sessions/api/routes.ts`](src/features/sessions/api/routes.ts) authenticates and validates ingestion requests.
3. [`src/features/sessions/service/session-service.ts`](src/features/sessions/service/session-service.ts) owns lifecycle transitions, accounting, idempotency, and persistence.
4. [`src/features/sessions/service/publisher.ts`](src/features/sessions/service/publisher.ts) decides what Discord shows and keeps the message rows; [`src/features/sessions/discord/messenger.ts`](src/features/sessions/discord/messenger.ts) renders and posts it in the bot half; [`src/features/sessions/discord/commands/`](src/features/sessions/discord/commands/) provides reporting and administration.

Discord is a projection and administration surface, not the source of session truth. Do not move lifecycle rules into API routes, jobs, or Discord handlers.

## The two halves

The application runs as two processes from one image, or as one process with `APP_ROLE=all`:

- **server** — owns PostgreSQL and every integration: Roblox ingestion, command logs, the Taiga client and webhook, the portal endpoints, Bloxlink and the Roblox web APIs. It answers every external HTTP request and runs every scheduled job. It holds no Discord token and never loads `discord.js`.
- **bot** — owns the Discord gateway and nothing else. It never creates a database client: everything it shows comes from the server half, and everything the server half wants shown arrives through the bot's ports.

The halves talk through *ports* ([`src/core/link.ts`](src/core/link.ts)): object literals of async methods, named after the feature. Calls cross the container network on `LINK_PORT`, authenticated with `INTERNAL_SECRET`, or go straight into the same process under `APP_ROLE=all`. `LINK_PORT` is separate from `API_PORT` so that publishing the API, or proxying the portal's `/internal/*` routes, never exposes the link. Never register the link routes on the API server, and never publish `LINK_PORT`. Both paths run the same codec, so a single-process run fails on anything the wire could not carry.

- Keep the split honest. [`tests/core/split.test.ts`](tests/core/split.test.ts) walks the runtime import graph: `src/bot.ts` must never reach `src/core/db.ts`, a feature's `service/`, `@prisma/client` or `pg`, and `src/server.ts` must never reach a `discord/` folder or `discord.js`. Type-only imports are fine and erased.
- A port is an object literal. Only its own enumerable methods can be called, so never expose a class instance.
- Values cross as `Date`, `bigint`, `Buffer`, `Map` and `Set` through the codec. Never hand-serialize a Roblox id; the codec never puts a native `bigint` on the wire.
- A `UserFacingError` thrown in one half arrives as a `UserFacingError` in the other, so refusals keep their wording. Anything else arrives as a `RemoteError`, logged in full where it was thrown.
- `LinkUnavailableError` means "the other half cannot act right now" — it is restarting, or Discord is not connected. Bot ports throw it when the gateway is not ready. Work on a timer treats it as "try later" and stays quiet. Never record something as shown in Discord when this was thrown.
- Each half owns orchestration of what it starts. Jobs, webhooks and ingestion are the server's: it decides, asks the bot to draw and post, then records what the bot says it did. Interactions are the bot's: it renders, and calls one server method per action. Refusal reasons are decided in the server method, next to the rows they are about.
- The bot asks the server which features run (`capabilities`) before it logs in, so Taiga's privileged intents follow the server's configuration. It reports `botReady` once the gateway is up, and the server runs every feature's `onBotReady` to catch Discord up. A server that restarts under a running bot asks the bot's `core.status` port instead.

## Feature architecture

Code belongs to exactly one of three layers:

- `src/core/` — configuration, database client, HTTP server, Discord client, logger, scheduler, the link between the two halves, and the feature contracts. Core must never import from `src/features/`.
- `src/shared/` — services more than one feature needs. Server-side: Bloxlink, runtime settings, permission roles, staff activity. Bot-side, under `src/shared/discord/`: access checks, presets, interaction logging. The shared server port is in [`src/shared/server-port.ts`](src/shared/server-port.ts).
- `src/features/<name>/` — one self-contained slice:
  - `domain/` — pure.
  - `service/` and `api/` — the server half: orchestration, persistence and transport.
  - `discord/` — the bot half.
  - `link.ts` — the contract between the halves: port names and the shapes they carry, nothing either half runs.
  - `server.ts` — exports `create<Name>Server(ctx): ServerFeature`.
  - `bot.ts` — exports `create<Name>Bot(ctx): BotFeature`.

A feature declares its routes, jobs, ports and lifecycle hooks on its `ServerFeature`, and its slash commands, `/config` pages, help and ports on its `BotFeature`. [`src/server.ts`](src/server.ts) and [`src/bot.ts`](src/bot.ts) compose them, and [`src/index.ts`](src/index.ts) only picks which half or halves this process runs. When adding a feature:

- Put every HTTP route on the server half. The bot has no public endpoints. If a route needs Discord, it calls a bot port.
- Give the bot half nothing that needs the database or an integration. If it needs data, add a method to the feature's server port.
- Register it in [`src/server.ts`](src/server.ts) and [`src/bot.ts`](src/bot.ts), and in [`src/features/command-data.ts`](src/features/command-data.ts) if it deploys a slash command of its own — that file is what `scripts/deploy-commands.ts` deploys. Keep the two gated identically so a manual deploy cannot install a command the running bot ignores. A feature that only has settings contributes a `ConfigSection` instead of a command, and adds nothing to `command-data.ts`.
- Namespace every component `customId` with the feature name. Features share the `interactionCreate` event, so each handler must ignore interactions it does not own.
- Return `null` from the factory when the feature is not configured, rather than half-registering it.
- Features must not import from each other. Promote anything genuinely shared into `src/shared/`.

## Start here

Before changing code:

- Check `git status` and preserve unrelated work.
- Read the implementation, its callers, and the relevant tests before editing.
- Use Node.js 24 or newer and install reproducibly with `npm ci` when dependencies are not already present.
- Review [`README.md`](README.md) for configuration, deployment, and user-facing behavior.
- Do not commit, push, change branches, deploy commands, or apply production migrations unless explicitly requested.

Useful entry points:

| Area | Source | Tests |
| --- | --- | --- |
| Configuration and environment validation | [`src/core/config.ts`](src/core/config.ts) | API and service tests |
| HTTP server, health checks, error contract | [`src/core/http.ts`](src/core/http.ts) | [`tests/sessions/api.test.ts`](tests/sessions/api.test.ts) |
| Feature contracts and composition | [`src/core/feature.ts`](src/core/feature.ts), [`src/server.ts`](src/server.ts), [`src/bot.ts`](src/bot.ts), [`src/index.ts`](src/index.ts) | [`tests/core/split.test.ts`](tests/core/split.test.ts) |
| The link between the halves | [`src/core/link.ts`](src/core/link.ts) | [`tests/core/link.test.ts`](tests/core/link.test.ts) |
| Roblox event ingestion | [`src/features/sessions/api/routes.ts`](src/features/sessions/api/routes.ts) | [`tests/sessions/api.test.ts`](tests/sessions/api.test.ts), [`tests/sessions/session-validation.test.ts`](tests/sessions/session-validation.test.ts) |
| Session lifecycle | [`src/features/sessions/service/session-service.ts`](src/features/sessions/service/session-service.ts) | [`tests/sessions/session-validation.test.ts`](tests/sessions/session-validation.test.ts) |
| Time accounting and reports | [`src/features/sessions/domain/`](src/features/sessions/domain/) | [`tests/sessions/accounting.test.ts`](tests/sessions/accounting.test.ts), [`tests/sessions/reporting.test.ts`](tests/sessions/reporting.test.ts) |
| Runtime configuration | [`src/shared/runtime-settings.ts`](src/shared/runtime-settings.ts) | [`tests/shared/runtime-settings.test.ts`](tests/shared/runtime-settings.test.ts) |
| Discord permissions | [`src/shared/permissions.ts`](src/shared/permissions.ts), [`src/shared/discord/access.ts`](src/shared/discord/access.ts), [`src/shared/permission-roles.ts`](src/shared/permission-roles.ts) | [`tests/sessions/commands.test.ts`](tests/sessions/commands.test.ts) |
| Session publishing | [`src/features/sessions/service/publisher.ts`](src/features/sessions/service/publisher.ts), [`src/features/sessions/discord/messenger.ts`](src/features/sessions/discord/messenger.ts) | [`tests/sessions/publisher.test.ts`](tests/sessions/publisher.test.ts) |
| Session commands | [`src/features/sessions/discord/commands/`](src/features/sessions/discord/commands/) | [`tests/sessions/commands.test.ts`](tests/sessions/commands.test.ts) |
| `/config` panel and its sections | [`src/features/config/`](src/features/config/), [`src/shared/discord/config-section.ts`](src/shared/discord/config-section.ts) | [`tests/config/`](tests/config/) |
| `/help` | [`src/features/help/`](src/features/help/), [`src/shared/discord/help.ts`](src/shared/discord/help.ts) | [`tests/help/`](tests/help/) |
| Store-owners portal endpoints | [`src/features/portal/`](src/features/portal/) | [`tests/portal/site-notify.test.ts`](tests/portal/site-notify.test.ts) |
| Taiga board integration | [`src/features/taiga/`](src/features/taiga/) | [`tests/taiga/`](tests/taiga/) |
| Database model | [`prisma/schema.prisma`](prisma/schema.prisma), [`prisma/migrations/`](prisma/migrations/) | Service and API tests |
| Roblox producer | [`roblox/server/MainModule.lua`](roblox/server/MainModule.lua) | Manual/integration validation |

## Non-negotiable domain invariants

### Session lifecycle and accounting

- The lifecycle is `ACTIVE` / `INACTIVE` -> `ENDED`. There is no reconnect grace period.
- Departures and shutdowns end the session at the event's instant. Stale-heartbeat processing ends it at `lastEventAt + HEARTBEAT_STALE_SECONDS`. A later join starts a new session.
- For every transition: close the open segment, add elapsed time to the state being left, update the session, then open the next segment. `ENDED` is terminal and opens no segment.
- `RECONNECTING` stays in the database enum, and `reconnectMilliseconds` stays on `Session`, because historical rows use both. Nothing writes them any more; the sweep closes any row an older build left in that state. Reconnecting time is excluded from report totals but still needed for wall-clock validation when editing an old session.
- Reports treat live sessions as ending at `endedAt ?? now`.
- Manual session edits must preserve `active + inactive + reconnecting == endedAt - startedAt`, where `reconnecting` is whatever the stored row already carries.
- Soft-deleted sessions must not participate in live-session queries or reports.

### Event processing and concurrency

- Event UUIDs are idempotency keys. A processed UUID must never apply its event twice.
- Process each batch in `lastEventAt` order so stale or reordered events cannot roll state backward.
- Lifecycle writes belong in serializable transactions. Preserve bounded retries for Prisma `P2034` and `P2002` conflicts.
- The sweep must re-check the state and timestamp it selected before writing; do not overwrite a concurrent heartbeat or join.
- PostgreSQL permits only one non-deleted live session per identity through the partial unique index in [`prisma/migrations/20260711000200_live_session_invariant/migration.sql`](prisma/migrations/20260711000200_live_session_invariant/migration.sql). Prisma cannot express this index, so it is intentionally absent from `schema.prisma`.

### Eligibility and destructive behavior

- Tracking disabled in runtime settings short-circuits ingestion and sweep processing.
- Rank boundaries are inclusive.
- A source-valid event below the configured minimum rank intentionally hard-purges that identity, its sessions, audit records, processed events, and Discord references. It also removes published session messages.
- A rank above the configured maximum is rejected and must not trigger the purge.
- The purge also removes the member's badge rows (`BadgeAward`, `BadgeCredit`, `BadgeProgress`), even when no `Identity` is left, because those rows are keyed by Roblox id and outlive it.
- Changes to purge criteria or scope are destructive behavior changes. Call them out explicitly and add regression coverage.

### Identifiers, batches, and time

- Roblox IDs cross JSON boundaries as decimal strings. The API currently accepts decimal strings or JSON numbers and converts them to `bigint`; never serialize a native JavaScript `bigint`.
- Keep the Roblox producer batch size of 100 within backend `MAX_BATCH_SIZE`.
- Under sender queue pressure, discard replaceable heartbeats before lifecycle events such as join, activity change, leave, or shutdown.
- Timestamps are instants in storage and transport. Reporting boundaries and manual date input use the configured IANA `REPORT_TIMEZONE`; preserve DST-safe, half-open date ranges.

### Badges and profiles

- The catalogue lives only in [`src/features/sessions/domain/badges.ts`](src/features/sessions/domain/badges.ts); the awarding job, the `/profile` card, and the `/badges` guide all read it.
- Badges count from each member's first tracked shift, including shifts from before badges existed. `BadgeSettings.launchedAt` is only a record of when the first pass ran; nothing counts from it.
- Hours come from `BadgeCredit` rows, one per settled session, with no relation to `Session`. A credit follows its session while it exists (edits update it, soft-deletes drop it) and survives the one-year retention delete. Do not compute hours from `Session` directly.
- Awards are rows first and DMs second. `notifiedAt` is set when the DM is sent or can never be (no linked Discord, DMs closed); any other failure leaves it owed. A badge, once awarded, is never revoked.
- A month is ranked once, through `buildLeaderboard`, after `MONTH_SETTLE_MILLISECONDS`, starting with the month of the first tracked shift — but never a month that session retention has started deleting, which would rank people on part of their time.
- The card's fonts are in `assets/fonts` (Nunito, OFL) and the runtime image copies that folder; the slim base image has no fonts.
- Badge artwork is stroked SVG paths on a 24×24 grid in [`src/features/sessions/discord/badge-icons.ts`](src/features/sessions/discord/badge-icons.ts), drawn for this bot. The hours badges are one family of rank insignia (chevrons, then stars) so they read as a ladder; the leaderboard and Veteran badges carry the lift theme. Keep icons free of numbers; the badge name carries the threshold. Check a change on a large icon sheet before it ships.

### Taiga integration

- The board is the source of truth for a card's column; the forum post is the projection. `data.status` on a webhook is authoritative — never derive state from `change.diff` alone, so a replayed delivery converges instead of drifting.
- Column names, forum tag names and Taiga card tags live only in [`src/features/taiga/domain/mapping.ts`](src/features/taiga/domain/mapping.ts). An unknown column must leave the post untouched rather than guess a tag set.
- Every tracked post gets its forum's `Bug` or `Suggestion` category tag once: at creation, or on reconcile for older rows, recorded in `TaigaCard.categoryTagged`. The tag is only ever added, never replaces another, and is not recorded while Discord failed or was unreachable. Category tags stay out of `KNOWN_FORUM_TAGS`, so column changes preserve them.
- The bot owns exactly the four board-state tags. Every other tag on a post belongs to the poster and must survive a column change — replace the state tags as a set, never the whole tag list.
- Deleting a card means "declined" in every column except `In game`, where it means the shipped card was cleared off the board and the post keeps its `Approved` tag.
- The bot flags a card row `deleting` before deleting the story in Taiga, so the webhook its own delete triggers is not read as somebody declining the post.
- Webhook deliveries are deduplicated on a hash of the raw body. A delivery is claimed before it is applied, so a partially failed delivery is repaired by the reconcile sweep, not by a retry.
- The webhook is answered by the server half even while the bot is away. A column change or decline whose post the bot could not retag (`LinkUnavailableError`) is put back on the card row, so the reconcile sweep that runs on `onBotReady` sees the difference and redoes it. Preserve that revert and its regression test in [`tests/taiga/sync.test.ts`](tests/taiga/sync.test.ts); without it a bot outage leaves posts stuck in their old column for good.
- The reconcile sweep may only treat missing cards as deleted when the entire board was read successfully. Preserve that guard and its regression test; without it one failed API call declines every post.
- No forum post older than `TaigaSettings.activatedAt` is ever touched. The integration must never back-fill existing forum posts.
- A card with no post gets one only when it carries exactly one of the Taiga tags `bug` or `suggestion` and sits in a known column other than `In game`. Existing cards qualify, whatever their age. Its `TaigaCard` has no `authorDiscordId`.
- Posts, comments and task lists made from the board carry no Taiga link, and board text must not be able to ping anyone.
- The forum listener ignores threads the bot opened, and a webhook waits for card creations still in flight from forum posts before treating a story as untracked. Both prevent loops and duplicates; keep their regression tests.
- A forwarded comment is recorded in `TaigaCardComment` only after Discord accepted it, so a bot outage is retried by the reconcile sweep. Comment edits and deletions are not mirrored.
- A post has at most one task list (`TaigaCard.tasksMessageId`): sent with the first task, edited in place, deleted with the last, and left alone while `tasksDigest` matches. The digest is stored only after Discord accepted the message. Reconcile reads the whole project's tasks once, never card by card.
- Taiga `PATCH`/`PUT` requires the object's current `version`; read before writing if an edit path is ever added.

### Runtime settings and Discord

- Every server setting is configured through `/config` and stored in PostgreSQL; none has an environment fallback. A feature contributes a settings page by returning a `ConfigSection` on `BotFeature.configSections`, reading and writing through its server port; `src/bot.ts` collects those and passes them to the configuration feature, so features stay independent of one another. Only credentials and hosts come from the environment.
- A section renders itself and applies its own component interactions. The panel owns the command, the manager check, navigation, and the acknowledgement. Namespace every section component with `config:<sectionId>:`, and keep a section to four action rows so the panel's navigation row fits.
- Build every page from the presets in [`src/shared/discord/config-presets.ts`](src/shared/discord/config-presets.ts) — `configPage`, the field-value helpers, and the button and select builders — rather than hand-rolling an embed or component. The presets are what keep independently contributed pages looking like one panel: they derive the page title from the section's own emoji and label, apply the brand colour, enforce the four-row limit, and give every page the same wording for an unset setting and the same shape of on/off switch. Extend the presets when a page needs something new.
- `/help` is built the same way from `BotFeature.help`, so it can never list a command the bot does not answer.
- Message intents are privileged and are requested only when the server half reports that it runs Taiga. Do not add them unconditionally — an unconfigured deployment would fail to log in.
- Discord access is cumulative. Guild administrators have manager access; otherwise take the maximum permission level from database roles. The bot reads the member's roles off the interaction and asks the server half which level they grant.
- Slash-command definitions synchronize at startup. When command shapes change, keep startup synchronization, [`scripts/deploy-commands.ts`](scripts/deploy-commands.ts), tests, and README documentation aligned.
- `SessionPublisher.refresh` (server half) serialises per session id, and a first post claims its row with an insert on the unique `sessionId` rather than an upsert. Both parts matter. Three independent callers drive refreshes: the sweep job, the periodic refresh job, and the presence endpoint. Two arriving together used to read "no message yet", both post, and leave one message orphaned — stuck at whatever state it was posted in, next to a live one. The bot's messenger only edits or posts and says which; a pass that loses the claim has the bot delete the message it just sent. Do not turn either back into a plain upsert.
- A session owns two independent Discord messages: the full record in the logs channel (`DiscordMessage`) and the short staff-chat announcement (`SessionAnnouncement`). Either channel may be unset. The announcement is written once when the shift starts and again when it ends or is removed — never on the periodic refresh — so live sessions are not edited every minute.
- The staff-chat announcement is a notification, not a record. `ANNOUNCEMENT_RETENTION_MILLISECONDS` after a shift settles, the `announcement cleanup` job takes the message down and drops its row; the logs channel keeps the permanent copy. Retention runs from `endedAt ?? deletedAt`, so removing an old session never resurrects its announcement. The job removes the message before deleting the row, so a failed removal retries instead of orphaning a message. The publisher enforces the same rule, and must keep doing so, or a restore or refresh would repost a shift that is already gone.
- Anything that removes a session's data must take both messages down: the sub-minute check in the publisher, the low-rank purge, and the retention cleanup.
- `SessionPublisher.restore` runs whenever the bot's gateway comes up (`onBotReady`). It first takes down removals queued while the bot was unreachable, then re-renders only live sessions, announcements still up, and records whose `Session.updatedAt` falls inside `RESTORE_WINDOW_MILLISECONDS`. A finished record can only be stale if its row changed while the bot could not show it; do not widen this back to every record on file, which cost a burst of Discord calls per restart.
- Sessions and command logs describe the same people, and [`src/shared/staff-activity.ts`](src/shared/staff-activity.ts) is the only place allowed to read both features' tables — neither feature may reach into the other. Keep what it answers honest in both directions: somebody the session tracker has never seen is *untracked*, never "off shift", and command records are kept for `PROCESSED_EVENT_RETENTION_DAYS` while sessions are kept for a year, so an old shift answers "nothing ran" because its records are gone. Surfaces must show nothing in both cases rather than a zero or an accusation.
- Discord publication failures must not become session state authority or corrupt persisted lifecycle state.

## Implementation conventions

- This is strict TypeScript with NodeNext ESM. Local TypeScript imports must use their emitted `.js` suffix.
- Preserve `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes` behavior from [`tsconfig.json`](tsconfig.json); fix types instead of weakening the compiler configuration.
- Within a feature, keep pure logic in `domain/`, orchestration and persistence in `service/`, transport validation in `api/`, and Discord-specific behavior in `discord/`. Prefer putting new logic in `domain/` where it can be unit tested without a client or a database. `service/` and `api/` are the server half and `discord/` is the bot half; neither imports the other, and both may import `domain/` and `link.ts`.
- Reuse existing Zod schemas, Prisma transaction patterns, and error conventions before introducing new abstractions.
- Validate at external boundaries: HTTP payloads, environment variables, Discord modal input, and external-service responses.
- Avoid broad catch blocks and silent recovery. Expected user errors should remain distinguishable from operational failures.
- Do not add a production dependency when the existing stack or a small local implementation is sufficient. Ask before adding a significant dependency.
- Never log or commit Discord tokens, Bloxlink keys, database credentials, Roblox ingestion secrets, raw authorization headers, or `.env` contents.
- Log through [`src/core/logger.ts`](src/core/logger.ts), never `console`. Pass a `category` from the closed list and, when a line is about a person, an `actor` holding their name rather than their ID; bind both once with `log.child({ category })` where a class logs repeatedly. Write the message as a short sentence and leave numbers to the fields — the renderer owns the layout. Attach the error itself as `err` so its cause and stack are formatted for you.
- Logs are read by a person watching `docker compose logs`, so anything that happens on a timer must stay silent when it found nothing to do: a scheduled job returns a sentence only when it acted, and routine traffic belongs at `debug`. Before adding an `info` line, ask whether it would still be worth reading on its five-hundredth repetition.
- Every log line says what was done, not just what arrived. A route calls `describeRequest` from [`src/core/http.ts`](src/core/http.ts) with a short sentence of what it read, wrote or sent, and marks traffic game servers send on a timer `routine` so it logs at `debug`. A Discord handler creates one `InteractionLog` from [`src/shared/discord/interaction-log.ts`](src/shared/discord/interaction-log.ts) per interaction it owns and settles it once: command modules return an `InteractionOutcome` saying what they sent, and a thrown error settles it as a refusal (user-facing) or a failure.

## Database and migrations

- After changing [`prisma/schema.prisma`](prisma/schema.prisma), run `npm run prisma:generate` and include the appropriate migration when storage behavior changes.
- Use `npm run prisma:migrate` only for a development database. Use `npm run prisma:deploy` only to apply already committed migrations to a deployment.
- Do not edit an already deployed migration casually. Add a new forward migration unless the migration is known to be unreleased.
- Review SQL migrations directly; the Prisma schema is not the complete database definition because of the live-session partial index.
- Treat hard deletes, column drops, backfills, uniqueness changes, and enum changes as high risk. Explain the compatibility and rollback implications before implementing them.
- Never run destructive or production database operations without explicit authorization and a backup/rollback plan.

## Testing strategy

Add or update the smallest test that proves the requested behavior. Bug fixes should include a regression test when the behavior is testable.

Focused commands:

```powershell
npx vitest run tests/sessions/api.test.ts
npx vitest run tests/sessions/api.test.ts -t "accepts an authenticated event"
npx vitest run tests/sessions/session-validation.test.ts
npx vitest run tests/taiga
```

Before finishing code changes, run:

```powershell
npm test
npm run typecheck
npm run build
```

Also run `npm run prisma:generate` after schema changes. There is currently no separate lint or format script; do not claim those checks ran.

Choose additional validation based on the affected surface:

- API changes: authentication order, payload limits, invalid/stale inputs, and response status/body.
- Lifecycle changes: duplicate and out-of-order events, deadline boundaries, concurrent sweeps, and all state transitions.
- Reporting changes: open sessions, deleted sessions, reconnect exclusion, timezone boundaries, and DST changes.
- Discord changes: permission levels, command definitions, empty/error states, and message update/delete behavior.
- Roblox changes: every allowed place, queue overflow behavior, shutdown flushing, and backend batch compatibility.
- Deployment changes: Compose interpolation, health/readiness behavior, secret handling, and migration order.

Documentation-only changes do not require the full test suite, but links, commands, and the final diff must still be reviewed.

## Keeping changes complete

When behavior changes, update all affected layers together:

- implementation and types;
- focused regression tests;
- Prisma schema and migrations when persistence changes;
- Roblox producer and backend validation when the wire contract changes;
- Discord command definitions and deployment synchronization when command shapes change;
- `.env.example`, Compose/Portainer configuration, and [`README.md`](README.md) when setup or operations change.

Before handing off, inspect `git diff` for unrelated churn, debug output, generated secrets, accidental lockfile changes, and missing tests or documentation. Report exactly what changed, which checks actually passed, any skipped validation, and only repository-specific follow-ups that remain.
