# Repository Guide for Coding Agents

The working agreement for `mylebot`: the rules every change must respect, and pointers to the rules of single features. Keep changes focused, preserve the invariants below, and trust the repository when this guide and the implementation differ.

## Read before you touch

These docs hold invariants the code alone does not explain. Read the matching one in full **before** planning or editing anything in its area:

| When the change touches | Read |
| --- | --- |
| Session messages in Discord: the logs record, the staff-chat announcement, refresh, restore, or `publisher.ts` / `messenger.ts` | [`docs/agents/session-publishing.md`](docs/agents/session-publishing.md) |
| Deleting people or their data: the low-rank purge, the former-staff check, or a new table that stores something about a person | [`docs/agents/data-removal.md`](docs/agents/data-removal.md) |
| Badges, hours, monthly ranking, the `/profile` card, or badge artwork | [`docs/agents/badges.md`](docs/agents/badges.md) |
| Anything in `src/features/taiga/`: cards, forum posts, tags, webhooks, reconcile | [`docs/agents/taiga.md`](docs/agents/taiga.md) |
| A `/config` page, its presets, or `/help` | [`docs/agents/config-and-help.md`](docs/agents/config-and-help.md) |

[`README.md`](README.md) introduces the bot, its commands and badges. The guides in [`docs/`](docs/) cover [configuration](docs/configuration.md), [deployment](docs/deployment.md), [the Taiga board](docs/taiga.md), [development and releasing](docs/development.md), and [troubleshooting](docs/troubleshooting.md); [`roblox/README.md`](roblox/README.md) covers the Roblox producer.

## What this service does

`mylebot` is a Discord bot built from independent feature modules. Its first and largest feature tracks eligible Roblox group members' play sessions in PostgreSQL and projects that state into Discord; others integrate the store-owners portal and the Taiga board.

The session data flow is:

1. [`roblox/`](roblox/) observes player presence and sends authenticated event batches.
2. [`src/features/sessions/api/routes.ts`](src/features/sessions/api/routes.ts) authenticates and validates ingestion requests.
3. [`src/features/sessions/service/session-service.ts`](src/features/sessions/service/session-service.ts) owns lifecycle transitions, accounting, idempotency, and persistence.
4. [`src/features/sessions/service/publisher.ts`](src/features/sessions/service/publisher.ts) decides what Discord shows and keeps the message rows; [`src/features/sessions/discord/messenger.ts`](src/features/sessions/discord/messenger.ts) renders and posts it in the bot half.

Discord is a projection and administration surface, not the source of session truth. Lifecycle rules stay in the session service, out of API routes, jobs, and Discord handlers. A Discord publication failure must never corrupt persisted lifecycle state or become an authority on it.

## The two halves

The application runs as two processes from one image, or as one process with `APP_ROLE=all`:

- **server** — owns PostgreSQL and every integration: Roblox ingestion, command logs, the Taiga client and webhook, the portal endpoints, Bloxlink and the Roblox web APIs. It answers every external HTTP request and runs every scheduled job. It holds no Discord token and never loads `discord.js`.
- **bot** — owns the Discord gateway and nothing else. It never creates a database client: everything it shows comes from the server half, and everything the server half wants shown arrives through the bot's ports.

[`tests/core/split.test.ts`](tests/core/split.test.ts) enforces this by walking the runtime import graph: `src/bot.ts` must never reach `src/core/db.ts`, a feature's `service/`, `@prisma/client` or `pg`, and `src/server.ts` must never reach a `discord/` folder or `discord.js`. Type-only imports are fine and erased.

### Ports

The halves talk through *ports* ([`src/core/link.ts`](src/core/link.ts)): object literals of async methods, named after the feature. Calls cross the container network on `LINK_PORT`, authenticated with `INTERNAL_SECRET`, or go straight into the same process under `APP_ROLE=all`. Both paths run the same codec, so a single-process run fails on anything the wire could not carry.

- `LINK_PORT` is separate from `API_PORT` so that publishing the API, or proxying the portal's `/internal/*` routes, never exposes the link. Never register the link routes on the API server, and never publish `LINK_PORT`.
- Only a port's own enumerable methods can be called, so never expose a class instance.
- Values cross as `Date`, `bigint`, `Buffer`, `Map` and `Set` through the codec. Never hand-serialize a Roblox id; the codec never puts a native `bigint` on the wire.
- A `UserFacingError` thrown in one half arrives as a `UserFacingError` in the other, so refusals keep their wording. Anything else arrives as a `RemoteError`, logged in full where it was thrown.
- `LinkUnavailableError` means "the other half cannot act right now": it is restarting, or Discord is not connected. Bot ports throw it when the gateway is not ready. Work on a timer treats it as "try later" and stays quiet. Never record something as shown in Discord when this was thrown.

### Who does what

- Each half owns orchestration of what it starts. Jobs, webhooks and ingestion are the server's: it decides, asks the bot to draw and post, then records what the bot says it did. Interactions are the bot's: it renders, and calls one server method per action. Refusal reasons are decided in the server method, next to the rows they are about.
- The bot asks the server which features run (`capabilities`) before it logs in, so Taiga's privileged intents follow the server's configuration. It reports `botReady` once the gateway is up, and the server runs every feature's `onBotReady` to catch Discord up. A server that restarts under a running bot asks the bot's `core.status` port instead.

## Feature architecture

Code belongs to exactly one of three layers:

- `src/core/` — configuration, database client, HTTP server, Discord client, logger, scheduler, the link between the two halves, and the feature contracts. Core must never import from `src/features/`.
- `src/shared/` — services more than one feature needs. The top level is server-side, `src/shared/discord/` is bot-side, and the shared server port is in [`src/shared/server-port.ts`](src/shared/server-port.ts).
- `src/features/<name>/` — one self-contained slice. Features must not import from each other; promote anything genuinely shared into `src/shared/`.
  - `domain/` — pure logic. Prefer putting new logic here, where it can be unit tested without a client or a database.
  - `service/` and `api/` — the server half: orchestration and persistence, and transport validation.
  - `discord/` — the bot half. It and the server half never import each other; both may import `domain/` and `link.ts`.
  - `link.ts` — the contract between the halves: port names and the shapes they carry, nothing either half runs.
  - `server.ts` — exports `create<Name>Server(ctx): ServerFeature`: routes, jobs, ports and lifecycle hooks.
  - `bot.ts` — exports `create<Name>Bot(ctx): BotFeature`: slash commands, `/config` pages, help and ports.

[`src/server.ts`](src/server.ts) and [`src/bot.ts`](src/bot.ts) compose the features, and [`src/index.ts`](src/index.ts) only picks which half or halves this process runs. Tests mirror the source under `tests/<feature>/`, `tests/core/` and `tests/shared/`.

When adding a feature:

- Put every HTTP route on the server half. The bot has no public endpoints. If a route needs Discord, it calls a bot port.
- Give the bot half nothing that needs the database or an integration. If it needs data, add a method to the feature's server port.
- Register it in [`src/server.ts`](src/server.ts) and [`src/bot.ts`](src/bot.ts), and in [`src/features/command-data.ts`](src/features/command-data.ts) if it deploys a slash command of its own — that file is what `scripts/deploy-commands.ts` deploys. Keep the two gated identically so a manual deploy cannot install a command the running bot ignores. A feature that only has settings contributes a `ConfigSection` instead of a command, and adds nothing to `command-data.ts`.
- Namespace every component `customId` with the feature name. Features share the `interactionCreate` event, so each handler must ignore interactions it does not own.
- Return `null` from the factory when the feature is not configured, rather than half-registering it.

## Before changing code

- Check `git status` and preserve unrelated work.
- Read the implementation, its callers, and the relevant tests before editing.
- Use Node.js 24 or newer and install reproducibly with `npm ci` when dependencies are not already present.
- Do not commit, push, change branches, deploy commands, or apply production migrations unless explicitly requested.

## Non-negotiable domain invariants

### Session lifecycle and accounting

- The lifecycle is `ACTIVE` / `INACTIVE` -> `ENDED`. There is no reconnect grace period.
- Departures and shutdowns end the session at the event's instant. Stale-heartbeat processing ends it at `lastEventAt + HEARTBEAT_STALE_SECONDS`. A later join starts a new session.
- For every transition: close the open segment, add elapsed time to the state being left, update the session, then open the next segment. `ENDED` is terminal and opens no segment.
- `RECONNECTING` stays in the database enum, and `reconnectMilliseconds` stays on `Session`, because historical rows use both. Nothing writes them any more; the sweep closes any row an older build left in that state. Reconnecting time is excluded from report totals but still needed for wall-clock validation when editing an old session.
- Reports treat live sessions as ending at `endedAt ?? now`.
- Manual session edits must preserve `active + inactive + reconnecting == endedAt - startedAt`, where `reconnecting` is whatever the stored row already carries.
- Soft-deleted sessions must not participate in live-session queries or reports.
- Sessions are never deleted for their age: badges and later features need every year. Only sessions under a minute, the low-rank purge, and the former-staff check delete rows. Queries over sessions must therefore be bounded, not read the whole table on a timer.
- Discord only shows the current calendar year in `REPORT_TIMEZONE`: `/session view`, the `/profile` figures, every `/leaderboard` period, and the history on a session record (which uses the year the shift ended in). A session that crosses New Year counts as part of both years. Badges, hours, and monthly ranking read every year.

### Event processing and concurrency

- Event UUIDs are idempotency keys. A processed UUID must never apply its event twice.
- Process each batch in `lastEventAt` order so stale or reordered events cannot roll state backward.
- Lifecycle writes belong in serializable transactions. Preserve bounded retries for Prisma `P2034` and `P2002` conflicts.
- The sweep must re-check the state and timestamp it selected before writing; do not overwrite a concurrent heartbeat or join.
- PostgreSQL permits only one non-deleted live session per identity through the partial unique index in [`prisma/migrations/20260711000200_live_session_invariant/migration.sql`](prisma/migrations/20260711000200_live_session_invariant/migration.sql). Prisma cannot express this index, so it is intentionally absent from `schema.prisma`.

### Eligibility and destructive behavior

- Tracking disabled in runtime settings short-circuits ingestion and sweep processing.
- Rank boundaries are inclusive. A source-valid event below the minimum permanently deletes that person's data; one above the maximum is only rejected.
- Changes to what gets deleted, or when, are destructive behavior changes. Call them out explicitly, add regression coverage, and follow [`docs/agents/data-removal.md`](docs/agents/data-removal.md).

### Identifiers, batches, and time

- Roblox IDs cross JSON boundaries as decimal strings. The API currently accepts decimal strings or JSON numbers and converts them to `bigint`; never serialize a native JavaScript `bigint`.
- Keep the Roblox producer batch size of 100 within backend `MAX_BATCH_SIZE`.
- Under sender queue pressure, discard replaceable heartbeats before lifecycle events such as join, activity change, leave, or shutdown.
- Timestamps are instants in storage and transport. Reporting boundaries and manual date input use the configured IANA `REPORT_TIMEZONE`; preserve DST-safe, half-open date ranges.

### Settings, permissions, and commands

- Every server setting is configured through `/config` and stored in PostgreSQL; none has an environment fallback. Only credentials and hosts come from the environment.
- Discord access is cumulative. Guild administrators have manager access; otherwise take the maximum permission level from database roles. The bot reads the member's roles off the interaction and asks the server half which level they grant.
- Message intents are privileged and are requested only when the server half reports that it runs Taiga. Do not add them unconditionally — an unconfigured deployment would fail to log in.
- Slash-command definitions synchronize at startup. When command shapes change, keep startup synchronization, [`scripts/deploy-commands.ts`](scripts/deploy-commands.ts), tests, and README documentation aligned.

### Staff activity across features

- Sessions and command logs describe the same people, and [`src/shared/staff-activity.ts`](src/shared/staff-activity.ts) is the only place allowed to read both features' tables.
- Keep what it answers honest in both directions. Somebody the session tracker has never seen is *untracked*, never "off shift". Command records are kept for `PROCESSED_EVENT_RETENTION_DAYS` while sessions are kept for good, so an old shift answers "nothing ran" because its records are gone. Surfaces must show nothing in both cases rather than a zero or an accusation.

## Implementation conventions

- This is strict TypeScript with NodeNext ESM. Local TypeScript imports must use their emitted `.js` suffix.
- Preserve `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes` behavior from [`tsconfig.json`](tsconfig.json); fix types instead of weakening the compiler configuration.
- Reuse existing Zod schemas, Prisma transaction patterns, and error conventions before introducing new abstractions.
- Validate at external boundaries: HTTP payloads, environment variables, Discord modal input, and external-service responses.
- Avoid broad catch blocks and silent recovery. Expected user errors should remain distinguishable from operational failures.
- Do not add a production dependency when the existing stack or a small local implementation is sufficient. Ask before adding a significant dependency.

### Logging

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

## Testing

Add or update the smallest test that proves the requested behavior. Bug fixes should include a regression test when the behavior is testable. Run one file, or one test in it, with `npx vitest run tests/sessions/api.test.ts -t "accepts an authenticated event"`.

Choose additional validation based on the affected surface:

- API changes: authentication order, payload limits, invalid/stale inputs, and response status/body.
- Lifecycle changes: duplicate and out-of-order events, deadline boundaries, concurrent sweeps, and all state transitions.
- Reporting changes: open sessions, deleted sessions, reconnect exclusion, timezone boundaries, and DST changes.
- Discord changes: permission levels, command definitions, empty/error states, and message update/delete behavior.
- Roblox changes: every allowed place, queue overflow behavior, shutdown flushing, and backend batch compatibility. The producer has no automated tests, so validate it by hand.
- Deployment changes: Compose interpolation, health/readiness behavior, secret handling, and migration order.

## Before handing off

A change is complete when every affected layer moved together:

- implementation and types;
- focused regression tests;
- [`CHANGELOG.md`](CHANGELOG.md), always: an entry under `## Unreleased` saying what changed for the people who use or run the bot, and anything they must do when updating. The release workflow moves these entries under the new version;
- Prisma schema and migrations when persistence changes;
- Roblox producer and backend validation when the wire contract changes;
- Discord command definitions and deployment synchronization when command shapes change;
- `.env.example`, Compose/Portainer configuration, and the matching guide in [`docs/`](docs/) when setup or operations change;
- this guide, or the doc under [`docs/agents/`](docs/agents/) that holds the rule, when an invariant changes. Each rule lives in one place.

Then, for code changes, all three must pass:

```sh
npm test
npm run typecheck
npm run build
```

There is no separate lint or format script; do not claim those checks ran. Documentation-only changes do not require the full test suite, but links, commands, and the final diff must still be reviewed.

Finally, inspect `git diff` for unrelated churn, debug output, generated secrets, accidental lockfile changes, and missing tests or documentation. Report exactly what changed, which checks actually passed, any skipped validation, and only repository-specific follow-ups that remain.
