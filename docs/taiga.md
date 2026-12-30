# Taiga integration

Set the `TAIGA_*` variables from [Configuration](configuration.md) first, and give the bot the Discord permissions listed there.

## Set up the board

Add a webhook in Taiga (*Project settings → Integrations → Webhooks*) pointing at `https://<your-host>/v1/taiga/webhook`, with the same secret as `TAIGA_WEBHOOK_SECRET`. The board needs the columns `Suggested`, `Planned`, `In progress`, `Done`, and `In game`.

## Forum posts to cards

Only forum posts created after you switch the integration on become cards.

Every tracked post also gets its forum's `Bug` or `Suggestion` tag, matched in any letter case. This happens once per post, without removing other tags, so a forum that lacks the tag at that moment is not revisited.

## Cards to forum posts

A card tagged `bug` or `suggestion` (not both) in `Suggested`, `Planned`, `In progress`, or `Done` gets a post in the matching forum, with the card's description and the column's tags. This includes cards that were on the board before the integration was switched on. Cards in `In game` are skipped.

## Comments and tasks

Comments on a card that has a post are copied into the post with the commenter's name, including comments written before the card was linked. **Everyone who can read the forum can read them**, so keep private notes off these cards. Later edits and deletions of a comment are not copied.

A post whose card has tasks also shows one task list, `Tasks (done/total)`, with each task's status. The bot edits it as tasks change and removes it when the card has none left. Task titles are visible to everyone who can read the forum. Nothing the bot posts from the board links back to Taiga.
