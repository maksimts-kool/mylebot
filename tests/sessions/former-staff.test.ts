import { DiscordAPIError, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { LinkUnavailableError } from "../../src/core/link.js";
import { SessionMessenger } from "../../src/features/sessions/discord/messenger.js";
import { FormerStaffService } from "../../src/features/sessions/service/former-staff.js";
import { SessionService } from "../../src/features/sessions/service/session-service.js";
import { PermissionLevel, highestLevel } from "../../src/shared/permissions.js";

const HOUR = 3_600_000;
const now = new Date("2027-03-01T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

type Options = {
  rank?: number | null;
  linked?: { discordUserId: string | null; known: boolean };
  member?: { roleIds: string[]; administrator: boolean } | null;
  since?: Date | null;
  roles?: Array<{ roleId: string; level: number }>;
  trackingEnabled?: boolean;
  shown?: unknown[][];
};

/** Somebody who left the group and has no staff role, for more than a day, unless told otherwise. */
function setup(options: Options = {}) {
  const {
    rank = 0, linked = { discordUserId: "42", known: true }, member = { roleIds: ["fan"], administrator: false },
    since = ago(25 * HOUR), roles = [{ roleId: "staff", level: PermissionLevel.STAFF }], trackingEnabled = true, shown = [],
  } = options;
  const person = { id: "identity-1", robloxUserId: 7n, robloxUsername: "Kuro", formerStaffSince: since };
  const db = {
    identity: { findMany: vi.fn().mockResolvedValue([person]), update: vi.fn() },
    session: { findMany: vi.fn().mockResolvedValue([]) },
    discordMessage: { deleteMany: vi.fn() },
    sessionAnnouncement: { deleteMany: vi.fn() },
  };
  for (const batch of shown) db.session.findMany.mockResolvedValueOnce(batch);
  const purge = vi.fn().mockResolvedValue(true);
  const discord = { memberAccess: vi.fn().mockResolvedValue(member), removeMessages: vi.fn().mockResolvedValue(undefined) };
  const log = { info: vi.fn(), error: vi.fn() };
  const service = new FormerStaffService({
    db, config: { DISCORD_GUILD_ID: "guild", ROBLOX_MIN_RANK: 5 }, log, discord,
    settings: { get: async () => ({ trackingEnabled }) },
    bloxlink: { linkedDiscord: async () => linked },
    ranks: { rankNumber: async () => rank },
    roles: {
      list: async () => roles,
      levelFor: async (ids: string[]) => highestLevel(roles.filter(({ roleId }) => ids.includes(roleId)).map(({ level }) => level)),
    },
    sessions: { purgeFormerStaff: purge },
  } as never);
  return { service, db, purge, discord, log };
}

describe("former staff", () => {
  it("removes somebody who left the group and lost their staff role, a day after both were first seen", async () => {
    const { service, purge, db } = setup();
    await expect(service.run(now)).resolves.toBe(1);
    expect(purge).toHaveBeenCalledWith(7n);
    // Nobody on shift is even considered.
    expect(db.identity.findMany.mock.calls[0]![0].where).toEqual({ sessions: { none: { state: { not: "ENDED" }, deletedAt: null } } });
  });

  it("only starts the clock the first time, and waits the whole day", async () => {
    const first = setup({ since: null });
    await expect(first.service.run(now)).resolves.toBe(0);
    expect(first.db.identity.update).toHaveBeenCalledWith({ where: { id: "identity-1" }, data: { formerStaffSince: now } });
    expect(first.purge).not.toHaveBeenCalled();

    const waiting = setup({ since: ago(24 * HOUR - 1) });
    await expect(waiting.service.run(now)).resolves.toBe(0);
    expect(waiting.purge).not.toHaveBeenCalled();
  });

  it.each([
    ["still holds a tracked group rank", { rank: 5 }],
    ["still has a staff role in Discord", { member: { roleIds: ["staff"], administrator: false } }],
    ["administers the Discord server", { member: { roleIds: [], administrator: true } }],
  ])("keeps somebody who %s, and stops the clock", async (_name, options) => {
    const { service, purge, db } = setup(options);
    await expect(service.run(now)).resolves.toBe(0);
    expect(purge).not.toHaveBeenCalled();
    expect(db.identity.update).toHaveBeenCalledWith({ where: { id: "identity-1" }, data: { formerStaffSince: null } });
  });

  it.each([
    ["Roblox could not say", { rank: null }],
    ["Bloxlink could not say", { linked: { discordUserId: null, known: false } }],
  ])("decides nothing when %s", async (_name, options) => {
    const { service, purge, db } = setup(options);
    await expect(service.run(now)).resolves.toBe(0);
    expect(purge).not.toHaveBeenCalled();
    expect(db.identity.update).not.toHaveBeenCalled();
  });

  it.each([
    ["left the Discord server", { member: null }],
    ["has no linked Discord account", { linked: { discordUserId: null, known: true } }],
  ])("counts somebody who %s as below Staff", async (_name, options) => {
    const { service, purge } = setup(options);
    await expect(service.run(now)).resolves.toBe(1);
    expect(purge).toHaveBeenCalledOnce();
  });

  it.each([
    ["tracking is off", { trackingEnabled: false }],
    ["no Staff role is configured", { roles: [] }],
  ])("checks nobody while %s", async (_name, options) => {
    const { service, db } = setup(options);
    await expect(service.run(now)).resolves.toBe(0);
    expect(db.identity.findMany).not.toHaveBeenCalled();
  });

  it("takes messages down before deleting anything, and keeps the rows when the bot is away", async () => {
    const batch = [{ id: "s1", discordMessage: { channelId: "logs", messageId: "m1" }, announcement: null }];
    const done = setup({ shown: [batch] });
    await expect(done.service.run(now)).resolves.toBe(1);
    expect(done.discord.removeMessages).toHaveBeenCalledWith([{ channelId: "logs", messageId: "m1" }]);
    expect(done.db.discordMessage.deleteMany).toHaveBeenCalledWith({ where: { sessionId: { in: ["s1"] } } });

    const away = setup({ shown: [batch] });
    away.discord.removeMessages.mockRejectedValue(new LinkUnavailableError("restarting"));
    await expect(away.service.run(now)).resolves.toBe(0);
    expect(away.db.discordMessage.deleteMany).not.toHaveBeenCalled();
    expect(away.purge).not.toHaveBeenCalled();
    expect(away.log.error).not.toHaveBeenCalled();
  });

  it("leaves somebody alone whose shift started after they were checked", async () => {
    const tx = {
      identity: {
        findUnique: vi.fn().mockResolvedValue({ id: "identity-1", sessions: [{ id: "s1", state: "ACTIVE", deletedAt: null }] }),
        delete: vi.fn(),
      },
      badgeAward: { deleteMany: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (operation) => operation(tx)) };
    await expect(new SessionService(db as never, {} as never).purgeFormerStaff(7n)).resolves.toBe(false);
    expect(tx.badgeAward.deleteMany).not.toHaveBeenCalled();
    expect(tx.identity.delete).not.toHaveBeenCalled();
  });
});

describe("a member's Discord access", () => {
  const log = { child: () => log } as never;
  const accessFrom = (fetch: ReturnType<typeof vi.fn>, ready = true) => new SessionMessenger({
    isReady: () => ready, guilds: { fetch: async () => ({ members: { fetch } }) },
  } as never, { DISCORD_GUILD_ID: "guild" } as never, log).port().memberAccess("42");
  const apiError = (code: number) => new DiscordAPIError({ code, message: "no" }, code, 404, "GET", "/", {});

  it("reads the roles from Discord itself, never the cache", async () => {
    const fetch = vi.fn().mockResolvedValue({
      roles: { cache: new Map([["staff", {}]]) }, permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
    });
    await expect(accessFrom(fetch)).resolves.toEqual({ roleIds: ["staff"], administrator: true });
    expect(fetch).toHaveBeenCalledWith({ user: "42", force: true });
  });

  it("answers null only for somebody who is not in the server", async () => {
    await expect(accessFrom(vi.fn().mockRejectedValue(apiError(10007)))).resolves.toBeNull();
    await expect(accessFrom(vi.fn().mockRejectedValue(apiError(50001)))).rejects.toThrow();
    await expect(accessFrom(vi.fn(), false)).rejects.toThrow(LinkUnavailableError);
  });
});
