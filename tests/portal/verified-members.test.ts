import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { BotContext, ServerContext } from "../../src/core/feature.js";
import { loadConfig } from "../../src/core/config.js";
import { buildHttpServer } from "../../src/core/http.js";
import { PortRegistry, httpPeer, localPeer, type Peer } from "../../src/core/link.js";
import { createAppLogger, setAppLogger } from "../../src/core/logger.js";
import { createPortalBot } from "../../src/features/portal/bot.js";
import { createPortalServer } from "../../src/features/portal/server.js";

const config = loadConfig({
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://example.invalid/db",
  ROBLOX_INGESTION_SECRET: "12345678901234567890123456789012",
  ROBLOX_UNIVERSE_ID: "100",
  ROBLOX_GROUP_ID: "200",
  ROBLOX_ALLOWED_PLACE_IDS: "300",
  SITE_NOTIFY_SECRET: "site-notify-secret-abcdefgh",
  DISCORD_GUILD_ID: "123456789012345678",
});
const log = createAppLogger(config);
setAppLogger(log);

const VERIFIED = { id: "1", name: "Verified" };
const member = (id: string, displayName: string, roles: string[]) =>
  ({ id, displayName, roles: { cache: new Map(roles.map((role) => [role, {}])) } });

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** The website's request, answered by the real server half. */
async function portalSite(bot: Peer) {
  const app = await buildHttpServer(config);
  await app.register(createPortalServer({ config, bot } as unknown as ServerContext).routes!);
  apps.push(app);
  return async () => {
    const response = await app.inject({
      method: "GET",
      url: "/internal/verified-members",
      headers: { authorization: `Bearer ${config.SITE_NOTIFY_SECRET}` },
    });
    return { status: response.statusCode, body: response.json() as unknown };
  };
}

/** Both halves joined by the link, with only Discord faked. */
async function setup(members = [member("10", "Mall Builder", ["1"]), member("11", "Visitor", [])]) {
  const isReady = vi.fn(() => true);
  const listMembers = vi.fn(async () => new Map(members.map((entry) => [entry.id, entry])));
  const guild = { roles: { fetch: async () => [VERIFIED] }, members: { list: listMembers } };
  const client = { isReady, guilds: { fetch: async () => guild } };
  const registry = new PortRegistry(log);
  const bot = createPortalBot({ client, config } as unknown as BotContext);
  for (const [name, port] of Object.entries(bot.ports ?? {})) registry.expose(name, port);
  return { isReady, listMembers, request: await portalSite(localPeer(registry)) };
}

const found = { status: 200, body: { members: [{ discordId: "10", discordName: "Mall Builder", robloxUsername: null }] } };
const unavailable = { status: 503, body: { error: "discord_not_ready" } };

describe("verified members across both halves", () => {
  it("lists the verified members and caches the answer", async () => {
    const { listMembers, request } = await setup();
    expect(await request()).toEqual(found);
    expect(await request()).toEqual(found);
    expect(listMembers).toHaveBeenCalledOnce();
  });

  it("answers an empty list when nobody is verified", async () => {
    const { request } = await setup([member("11", "Visitor", [])]);
    expect(await request()).toEqual({ status: 200, body: { members: [] } });
  });

  it("answers 503 while the gateway is not connected", async () => {
    const { isReady, request } = await setup();
    isReady.mockReturnValue(false);
    expect(await request()).toEqual(unavailable);
  });

  it("answers 503 when the lookup fails, and asks Discord again next time", async () => {
    const { listMembers, request } = await setup();
    listMembers.mockRejectedValueOnce(new Error("Discord is having a moment"));
    expect(await request()).toEqual(unavailable);
    expect(await request()).toEqual(found);
    expect(listMembers).toHaveBeenCalledTimes(2);
  });

  it("answers 503 when the bot container cannot be reached", async () => {
    const request = await portalSite(httpPeer({ baseUrl: "http://127.0.0.1:1", secret: "unused" }));
    expect(await request()).toEqual(unavailable);
  });
});
