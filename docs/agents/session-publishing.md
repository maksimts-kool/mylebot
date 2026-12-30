# Session publishing

How sessions appear in Discord. [`publisher.ts`](../../src/features/sessions/service/publisher.ts) (server half) decides what is shown and owns the message rows; [`messenger.ts`](../../src/features/sessions/discord/messenger.ts) (bot half) only edits or posts, and says which. Tests: [`publisher.test.ts`](../../tests/sessions/publisher.test.ts), [`announcement-retention.test.ts`](../../tests/sessions/announcement-retention.test.ts), [`current-year.test.ts`](../../tests/sessions/current-year.test.ts).

## Two messages per session

- A session owns two independent messages: the full record in the logs channel (`DiscordMessage`) and the short staff-chat announcement (`SessionAnnouncement`). Either channel may be unset.
- The announcement is written once when the shift starts and again when it ends or is removed. The periodic refresh skips it, so live sessions are not edited every minute.
- Anything that removes a session's data must take both messages down: the sub-minute check in the publisher, the low-rank purge, the former-staff check, and the session data cleanup.

## Refreshing without duplicates

`SessionPublisher.refresh` has two protections, and both matter:

- It serialises per session id.
- A first post claims its row with an insert on the unique `sessionId`. A pass that loses the claim has the bot delete the message it just sent.

Independent callers drive refreshes, including the sweep job, the periodic refresh job, and the presence endpoint. Two arriving together used to read "no message yet", both post, and leave one message orphaned: stuck at whatever state it was posted in, next to a live one. Keep both protections, and keep the claim an insert for both messages: a plain upsert brings that bug back.

## Announcement retention

- The announcement is a notification, not a record. `ANNOUNCEMENT_RETENTION_MILLISECONDS` after a shift settles, the `announcement cleanup` job takes the message down and drops its row; the logs channel keeps the permanent copy.
- Retention runs from `endedAt ?? deletedAt`, so removing an old session never resurrects its announcement.
- The job removes the message before deleting the row, so a failed removal retries instead of orphaning a message.
- The publisher must keep enforcing the same rule, or a restore or refresh would repost a shift that is already gone.

## Restoring after a bot outage

`SessionPublisher.restore` runs whenever the bot's gateway comes up (`onBotReady`):

1. It takes down removals queued while the bot was unreachable.
2. It re-renders only live sessions, announcements still up, and records whose `Session.updatedAt` falls inside `RESTORE_WINDOW_MILLISECONDS`.

A finished record can only be stale if its row changed while the bot could not show it. Keep the window: restoring every record on file cost a burst of Discord calls per restart.
