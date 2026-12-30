# Troubleshooting

- **Won't start:** a required variable is missing or invalid — the error names it.
- **`/ready` returns 503:** on `server`, the database is unreachable or migrations have not run. On `bot`, the Discord gateway is not connected yet.
- **Commands answer "could not be completed":** `bot` cannot reach `server`. Check that `server` is healthy and both containers have the same `INTERNAL_SECRET`.
- **Roblox gets 401:** the game's secret and `ROBLOX_INGESTION_SECRET` differ.
- **No session messages:** pick a logs channel in `/config` and check the tracking page's health.
- **Commands missing:** check the token and IDs, then run `npm run commands:deploy`.
