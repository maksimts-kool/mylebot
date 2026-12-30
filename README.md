<p align="center">
  <img src="./assets/readme/hero.png" width="100%" alt="MyLE Bot, the staff bot for My Lifts – Elevators. Below the title, a /profile card shows a staff member's rank, hours, shifts and badges.">
</p>

# MyLE Bot

A Discord bot for the staff of the Roblox game My Lifts – Elevators. It records who was on shift and for how long, keeps a log of every Adonis command, and keeps Discord forums and a Taiga board in step.

The picture is a real `/profile` card, filled with sample data.

## What it does

- **Shifts** — the game reports who is playing, and the bot records each shift and posts it to Discord.
- **Leaderboards, profiles and badges** — time on shift by week, month or year, and badges earned automatically.
- **Adonis command logs** — every staff command, grouped by Roblox server, with a button that takes someone's command access away for 15 minutes.
- **Taiga sync** — bug reports and suggestions become cards, tagged cards become forum posts, and status, comments and tasks follow.
- **Verification cleanup** — reminds unverified members, and removes them after 30 days.
- **Portal endpoints** — lets the store-owners portal send DMs and look up verified members.

## Commands

**Everyone**

| Command | What it does |
| --- | --- |
| `/leaderboard [period]` | Staff ranked by time this week, month, or year. |
| `/profile [user]` | A member's card: rank, this year's shifts, and badges. |
| `/badges` | Every badge, how to earn it, and your progress. |
| `/help` | Every command and whether you can run it. |

**Staff**

| Command | What it does |
| --- | --- |
| `/session active [user]` | Who is on shift now, or one member's live session. |
| `/session view user` | A member's sessions this year. Admins can add, edit, and remove them. |

**Managers**

| Command | What it does |
| --- | --- |
| `/config` | The settings panel. |
| `/verification status` | Unverified members and their deadlines. |

Manager commands and `/badges` reply privately; the rest reply in the channel.

### Badges

| Badge | How it is earned |
| --- | --- |
| 10, 50, 150, 500, 1000 hours | Active time on shift. Inactive time does not count. |
| Staff of the month | Finishing a calendar month #1 on `/leaderboard`. Repeatable. |
| Top 3 | Finishing a calendar month in the top 3. Repeatable. |
| Veteran | One year since the member was first tracked. |

Everything counts from a member's first tracked shift, in every year. New badges arrive by DM, several at once in one message; a member with closed DMs still gets the badge. A month is ranked an hour after it ends in `REPORT_TIMEZONE`.

## Quick start

You need Docker, a Discord bot in your server, and a Roblox experience and group.

```sh
cp .env.example .env
```

Fill in `.env` ([what each value means](docs/configuration.md)), then start it:

```sh
docker compose up --build -d
```

It is running when `http://127.0.0.1:3000/ready` answers. Then:

1. Put an HTTPS reverse proxy in front of port `3000`, so Roblox can reach it.
2. Install the [Roblox package](roblox/README.md) in every place you want tracked.
3. Run `/config` in Discord to choose the channels and who gets Staff, Admin, and Manager access.

Slash commands sync when the bot starts.

> [!WARNING]
> The bot permanently deletes the sessions and badges of people who are no longer staff. Check `ROBLOX_MIN_RANK` and the roles in `/config` before you turn tracking on, and read [who gets deleted](docs/configuration.md#who-gets-deleted).

## How it works

<p align="center">
  <img src="./assets/readme/how-it-works.svg" width="100%" alt="The Roblox game, the Taiga board and the portal talk to the server container. The server stores everything in PostgreSQL and exchanges data with the bot container, the only part connected to Discord.">
</p>

`server` and `bot` run from one image. `server` takes everything in and owns the data; `bot` only talks to Discord. If `bot` goes down, `server` keeps recording, and Discord catches up when it returns.

## Guides

| Guide | What is in it |
| --- | --- |
| [Configuration](docs/configuration.md) | Environment variables, Discord permissions, who gets deleted, and what is kept. |
| [Deployment](docs/deployment.md) | Docker Compose, Portainer, networking, and upgrades. |
| [Roblox package](roblox/README.md) | Session tracker and Adonis plugin. |
| [Taiga](docs/taiga.md) | Webhook, columns, tags, comments, and tasks. |
| [Troubleshooting](docs/troubleshooting.md) | What common errors mean. |
| [Development](docs/development.md) | Running locally, tests, and releasing. |

Changes are listed in [`CHANGELOG.md`](CHANGELOG.md). Never commit `.env` or share the tokens in it.
