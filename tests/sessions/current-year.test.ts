import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionsServerPort } from "../../src/features/sessions/service/sessions-port.js";

/** Sessions are kept for good, so these reads are what keeps older years out of Discord. */
describe("sessions Discord may show", () => {
  // Midnight on January 1 in Tallinn.
  const yearStart = new Date("2026-12-31T22:00:00Z");
  const thisYear = { identityId: "identity-1", deletedAt: null, OR: [{ endedAt: null }, { endedAt: { gt: yearStart } }] };
  const identity = { id: "identity-1", robloxUserId: 7n, robloxUsername: "Kuro", discordUserId: "42" };

  beforeEach(() => { vi.useFakeTimers({ now: new Date("2027-01-01T09:00:00Z") }); });
  afterEach(() => { vi.useRealTimers(); });

  function port() {
    const db = {
      identity: { findUnique: vi.fn().mockResolvedValue(identity), findFirst: vi.fn().mockResolvedValue(identity) },
      session: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue({ rankName: "[LE] Lift Engineer", rankNumber: 7 }),
      },
    };
    const sessions = sessionsServerPort({
      db, config: { REPORT_TIMEZONE: "Europe/Tallinn" }, headshot: async () => null,
      badges: { standing: async () => ({ activeMs: 0, firstTrackedAt: null, awards: [] }) },
    } as never);
    return { db, sessions };
  }

  it("lists only the current year's sessions in the history", async () => {
    const { db, sessions } = port();
    await sessions.history("identity-1");
    expect(db.session.findMany.mock.calls[0]![0].where).toEqual(thisYear);
  });

  it("counts only the current year on a profile, but keeps the rank from an older shift", async () => {
    const { db, sessions } = port();
    await expect(sessions.profile("42", true)).resolves.toMatchObject({
      stats: null, rank: { name: "[LE] Lift Engineer", number: 7 },
    });
    expect(db.session.findMany.mock.calls[0]![0].where).toEqual(thisYear);
  });
});
