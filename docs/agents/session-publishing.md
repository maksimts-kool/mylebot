# Session publishing

How sessions appear in Discord. [`publisher.ts`](../../src/features/sessions/service/publisher.ts) (server half) decides what is shown and owns the message rows; [`messenger.ts`](../../src/features/sessions/discord/messenger.ts) (bot half) only edits or posts, and says which. Tests: [`publisher.test.ts`](../../tests/sessions/publisher.test.ts), [`current-year.test.ts`](../../tests/sessions/current-year.test.ts).

## One message per session

- A session owns one message: the full record in the logs channel (`DiscordMessage`). With no logs channel set, nothing is posted.
- Anything that removes a session's data must take its message down: the sub-minute check in the publisher, the low-rank purge, the former-staff check, and the session data cleanup.
- Earlier versions also announced each shift in a staff chat channel. Nothing posts or edits those any more. The `SessionAnnouncement` table stays only so `SessionPublisher.removeLegacyAnnouncements` can take down what was left up, whenever the bot's gateway comes up, and so the purge, the former-staff check and the data cleanup cannot orphan one before then. `RuntimeSettings.staffChannelId` is unused and stays so a rollback works.

## Refreshing without duplicates

`SessionPublisher.refresh` has two protections, and both matter:

- It serialises per session id.
- A first post claims its row with an insert on the unique `sessionId`. A pass that loses the claim has the bot delete the message it just sent.

Independent callers drive refreshes, including the sweep job, the periodic refresh job, and the presence endpoint. Two arriving together used to read "no message yet", both post, and leave one message orphaned: stuck at whatever state it was posted in, next to a live one. Keep both protections, and keep the claim an insert: a plain upsert brings that bug back.

## Restoring after a bot outage

`SessionPublisher.restore` runs whenever the bot's gateway comes up (`onBotReady`):

1. It takes down removals queued while the bot was unreachable.
2. It re-renders only live sessions and records whose `Session.updatedAt` falls inside `RESTORE_WINDOW_MILLISECONDS`.

A finished record can only be stale if its row changed while the bot could not show it. Keep the window: restoring every record on file cost a burst of Discord calls per restart.
