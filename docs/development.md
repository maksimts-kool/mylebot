# Development

## Run it locally

You need Node.js 24+ and a development PostgreSQL. In `.env`, point `DATABASE_URL` at `127.0.0.1`.

```sh
cp .env.example .env          # then fill it in
npm ci
npm run prisma:generate
npm run prisma:migrate        # development database only
```

Then start it with live reload, in Bash:

```sh
NODE_OPTIONS=--env-file=.env npm run dev
```

or in PowerShell:

```powershell
$env:NODE_OPTIONS = "--env-file=.env"
npm run dev
```

It is up when `http://127.0.0.1:3000/health` and `/ready` answer.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Run with live reload. |
| `npm test` | Run the tests. |
| `npm run typecheck` | Check types. |
| `npm run build` | Compile to `dist/`. |
| `npm run simulate` | Send a fake session to a running API. |
| `npm run prisma:deploy` | Apply migrations to a deployed database. |

`npx tsx scripts/render-readme-hero.ts` redraws the README's hero image from the real `/profile` card and [`hero-layout.svg`](../assets/readme/source/hero-layout.svg), with made-up data.

Code layout and the rules for changing it are in [`AGENTS.md`](../AGENTS.md).

## Releasing

1. Describe the changes under `## Unreleased` in [`CHANGELOG.md`](../CHANGELOG.md) and push to `main`.
2. On GitHub, open **Actions → Release → Run workflow** and pick `patch`, `minor`, or `major`. Or from a terminal:

   ```sh
   gh workflow run release.yml -f bump=patch
   ```

GitHub runs the tests, raises the version, moves the changelog entries under it, then commits, tags, and publishes the release.
