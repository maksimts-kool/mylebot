# Configuration

## Environment variables

Every variable is listed in [`.env.example`](../.env.example). The important ones:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection, used by `server` only. Use host `db` inside Docker, `127.0.0.1` outside it. |
| `POSTGRES_PASSWORD` | Database password for Compose. Change it. |
| `DISCORD_TOKEN` | Bot token, used by `bot` only. With `APP_ROLE=all`, empty runs the API only. |
| `DISCORD_APPLICATION_ID`, `DISCORD_GUILD_ID` | Your Discord application and server. |
| `BLOXLINK_API_KEY` | Maps Discord accounts to Roblox accounts. |
| `ROBLOX_INGESTION_SECRET` | Shared secret with the Roblox game. Use 32+ random characters. |
| `ROBLOX_UNIVERSE_ID`, `ROBLOX_GROUP_ID`, `ROBLOX_ALLOWED_PLACE_IDS` | Which game, group, and places are accepted. |
| `ROBLOX_MIN_RANK`, `ROBLOX_MAX_RANK` | Group ranks that are tracked. |
| `REPORT_TIMEZONE` | Timezone for reports and typed dates, e.g. `Europe/Tallinn`. |
| `INTERNAL_SECRET` | Shared secret `server` and `bot` use with each other. Use 32+ random characters. |

Optional features switch on when their variables are set:

- **Verification** — `VERIFICATION_CHANNEL_ID` and `VERIFICATION_UNVERIFIED_ROLE_ID`.
- **Taiga** — `TAIGA_USERNAME`, `TAIGA_PASSWORD`, `TAIGA_PROJECT_SLUG`, and `TAIGA_WEBHOOK_SECRET`.
- **Portal** — `SITE_NOTIFY_SECRET`, matching the site's `BOT_NOTIFY_SECRET`.

## In Discord

A server administrator sets everything else with `/config`: tracking on/off, the logs and staff chat channels, command logs, Taiga forums, and which roles get Staff, Admin, or Manager access. Each page shows a health check when something is wrong.

The bot needs **View Channel**, **Send Messages**, **Embed Links**, and **Read Message History** in the channels it posts to. Some features need more:

| Feature | Extra Discord setup |
| --- | --- |
| Verification | **Server Members Intent**, **Kick Members**, bot role above `Unverified`. |
| Taiga | **Message Content Intent**; **Send Messages** (creates posts), **Send Messages in Threads**, and **Manage Threads** in both forums; forum tags `New`, `Approved`, `In progress`, `Declined`, plus `Bug` and `Suggestion` for posts made from cards. |
| Command logs | **Create Public Threads**, **Send Messages in Threads**, **Manage Threads**. |

## Who gets deleted

> [!WARNING]
> People who are no longer staff are permanently deleted: every session from every year, badges, and their session messages in Discord. This cannot be undone.

The bot checks hourly and deletes somebody once **both** are true for 24 hours:

- their group rank is below `ROBLOX_MIN_RANK`, or they left the group;
- their Discord roles no longer give Staff access in `/config`, or they left the server, or have no linked account.

It checks nobody while tracking is off or no Staff role is configured, and never treats a failed lookup as a no.

A player *reported by the game* below `ROBLOX_MIN_RANK` is deleted at once. A rank above `ROBLOX_MAX_RANK` is only rejected. Command logs are not part of this.

## Data and security

- Never commit `.env` or share the tokens and secrets in it.
- Keep PostgreSQL private and back up the `postgres_data` volume before upgrades.
- Sessions under one minute are dropped. Every other session is kept for good, but Discord only shows the current calendar year (in `REPORT_TIMEZONE`). Command records are kept for `PROCESSED_EVENT_RETENTION_DAYS`.
