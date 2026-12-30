# Badges and profiles

The catalogue lives only in [`badges.ts`](../../src/features/sessions/domain/badges.ts); the awarding job, the `/profile` card, and the `/badges` guide all read it. Tests: [`badges.test.ts`](../../tests/sessions/badges.test.ts).

## Awarding

- Badges count from each member's first tracked shift, including shifts from before badges existed. `BadgeSettings.launchedAt` is only a record of when the first pass ran; nothing counts from it.
- Awards are rows first and DMs second. `notifiedAt` is set when the DM is sent or can never be (no linked Discord, DMs closed); any other failure leaves it owed.
- A badge, once awarded, is never revoked.
- A month is ranked once, through `buildLeaderboard`, after `MONTH_SETTLE_MILLISECONDS`, starting with the month of the first tracked shift.
- Veteran needs a shift within the past year as well as a first shift over a year ago. An identity is not deleted for being idle, so the query has to check this.

## Hours

- Hours come from `BadgeCredit` rows, one per settled session, with no relation to `Session`. Compute hours from these rows, never from `Session` directly.
- A credit follows its session while it exists (edits update it, soft-deletes drop it) and survives the row being gone.
- A pass reads every session once per process and afterwards only those changed since.

## Card and artwork

- The card's fonts are in `assets/fonts` (Nunito, OFL) and the runtime image copies that folder; the slim base image has no fonts.
- Badge artwork is stroked SVG paths on a 24×24 grid in [`badge-icons.ts`](../../src/features/sessions/discord/badge-icons.ts), drawn for this bot.
- The hours badges are one family of rank insignia (chevrons, then stars) so they read as a ladder; the leaderboard and Veteran badges carry the lift theme.
- Keep icons free of numbers; the badge name carries the threshold.
- Check a change on a large icon sheet before it ships.
