# Removing a person's data

Two paths permanently delete everything the tracker holds about a person. Changing the criteria or scope of either is a destructive behavior change: call it out explicitly and add regression coverage. Tests: [`former-staff.test.ts`](../../tests/sessions/former-staff.test.ts), [`session-validation.test.ts`](../../tests/sessions/session-validation.test.ts).

## What both delete

- The identity, its sessions, audit records, processed events, and Discord references, and its published session messages.
- The member's badge rows (`BadgeAward`, `BadgeCredit`, `BadgeProgress`), even when no `Identity` is left, because those rows are keyed by Roblox id and outlive it.
- Command logs are left alone.

## The low-rank purge

A source-valid event below the configured minimum rank intentionally hard-purges that person at once. The game drops players below the minimum rank before reporting them, so this rarely fires. A rank above the configured maximum is rejected and must not trigger the purge.

## The former-staff check

[`former-staff.ts`](../../src/features/sessions/service/former-staff.ts) is what removes people who left. Hourly, it deletes anybody whose group rank is below the minimum **and** whose Discord access is below Staff, once both have held for `FORMER_STAFF_GRACE_MILLISECONDS` (counted from `Identity.formerStaffSince`).

Preserve these guards and their tests:

- A failed lookup decides nothing.
- Nobody on shift is touched.
- It does nothing while tracking is off or no Staff role is configured.
- It takes messages down before deleting rows, so a bot outage cannot orphan them.
