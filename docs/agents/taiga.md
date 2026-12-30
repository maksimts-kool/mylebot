# Taiga integration

The board is the source of truth for a card's column; the forum post is the projection. Tests: [`tests/taiga/`](../../tests/taiga/).

## Columns and tags

- `data.status` on a webhook is authoritative. Never derive state from `change.diff` alone, so a replayed delivery converges instead of drifting.
- Column names, forum tag names and Taiga card tags live only in [`mapping.ts`](../../src/features/taiga/domain/mapping.ts). An unknown column must leave the post untouched rather than guess a tag set.
- The bot owns exactly the four board-state tags. Every other tag on a post belongs to the poster and must survive a column change: replace the state tags as a set, never the whole tag list.
- Every tracked post gets its forum's `Bug` or `Suggestion` category tag once: at creation, or on reconcile for older rows, recorded in `TaigaCard.categoryTagged`. The tag is only ever added, never replaces another, and is not recorded while Discord failed or was unreachable. Category tags stay out of `KNOWN_FORUM_TAGS`, so column changes preserve them.

## Deleting cards

- Deleting a card means "declined" in every column except `In game`, where it means the shipped card was cleared off the board and the post keeps its `Approved` tag.
- The bot flags a card row `deleting` before deleting the story in Taiga, so the webhook its own delete triggers is not read as somebody declining the post.

## Webhooks and the reconcile sweep

- Deliveries are deduplicated on a hash of the raw body. A delivery is claimed before it is applied, so a partially failed delivery is repaired by the reconcile sweep, not by a retry.
- The webhook is answered by the server half even while the bot is away. A column change or decline whose post the bot could not retag (`LinkUnavailableError`) is put back on the card row, so the reconcile sweep that runs on `onBotReady` sees the difference and redoes it. Preserve that revert and its regression test in [`sync.test.ts`](../../tests/taiga/sync.test.ts); without it a bot outage leaves posts stuck in their old column for good.
- The sweep may only treat missing cards as deleted when the entire board was read successfully. Preserve that guard and its regression test; without it one failed API call declines every post.

## Creating posts and cards

- No forum post older than `TaigaSettings.activatedAt` is ever touched. The integration must never back-fill existing forum posts.
- A card with no post gets one only when it carries exactly one of the Taiga tags `bug` or `suggestion` and sits in a known column other than `In game`. Existing cards qualify, whatever their age. Its `TaigaCard` has no `authorDiscordId`.
- The forum listener ignores threads the bot opened, and a webhook waits for card creations still in flight from forum posts before treating a story as untracked. Both prevent loops and duplicates; keep their regression tests.

## What the bot posts from the board

- Posts, comments and task lists made from the board carry no Taiga link, and board text must not be able to ping anyone.
- A forwarded comment is recorded in `TaigaCardComment` only after Discord accepted it, so a bot outage is retried by the reconcile sweep. Comment edits and deletions are not mirrored.
- A post has at most one task list (`TaigaCard.tasksMessageId`): sent with the first task, edited in place, deleted with the last, and left alone while `tasksDigest` matches. The digest is stored only after Discord accepted the message.
- Reconcile reads the whole project's tasks once, never card by card.

## Writing to Taiga

`PATCH`/`PUT` requires the object's current `version`; read before writing if an edit path is ever added.
