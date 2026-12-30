# Deployment

## Docker Compose

You need Docker Engine 25+ and Docker Compose 2.20.2+. Fill in `.env` as described in [Configuration](configuration.md), then:

```sh
docker compose up --build -d
```

This starts three containers; `server` and `bot` run the same image:

- `server` — owns PostgreSQL and every integration: the Roblox API, command logs, the Taiga webhook, the portal endpoints, Bloxlink, and every scheduled job. It runs the migrations and is the only container published, on `127.0.0.1:3000`. It has no Discord token.
- `bot` — holds the Discord gateway and nothing else. It has no database connection and no published port. It gets data from `server` and posts what `server` asks it to.
- `db` — PostgreSQL 17.

### Networking

- Put an HTTPS reverse proxy in front of port `3000`. Roblox must reach the API over HTTPS.
- `server` and `bot` call each other on port `3001` over the compose network, authenticated with `INTERNAL_SECRET`. That port is never published. Keep it out of your reverse proxy too.

### When one half is down

If `bot` is down, `server` keeps recording sessions, command runs and Taiga changes, and Discord catches up when `bot` reconnects. If `server` is down, slash commands answer with an error.

## Portainer with a shared PostgreSQL

On a host that already runs a shared PostgreSQL, deploy [`compose.portainer.yml`](../compose.portainer.yml) as a Git stack from this repository, so a pull-and-redeploy follows `main`. Put the `.env` values in the stack environment.

It has no bundled database: `server` connects to `shared-postgres` on the external `shared-db` network (override with `SHARED_DB_HOST` and `SHARED_DB_NETWORK`), and only `server` joins that network.

## Build cache

Updates are quick because Docker reuses the installed npm packages from its build cache until the dependencies change. `docker builder prune` and `docker system prune` empty that cache, and the next deployment then installs everything again.

## One process

Setting `APP_ROLE=all` runs both halves in one process, which is what `npm run dev` does.

## Health and upgrades

- `/health` says the process is up. `/ready` also checks the database on `server`, and the Discord connection on `bot`.
- Back up the `postgres_data` volume before upgrading, and read the [changelog](../CHANGELOG.md).

If something is wrong, see [Troubleshooting](troubleshooting.md).
