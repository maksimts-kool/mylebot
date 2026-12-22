import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadConfig, type Config } from "../../src/core/config.js";
import { buildHttpServer } from "../../src/core/http.js";
import { portalRoutes, type PortalRouteOptions } from "../../src/features/portal/api/routes.js";
import { renderDirectMessage } from "../../src/features/portal/discord/direct-message.js";

const baseEnv = {
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://example.invalid/db",
  ROBLOX_INGESTION_SECRET: "12345678901234567890123456789012",
  ROBLOX_UNIVERSE_ID: "100",
  ROBLOX_GROUP_ID: "200",
  ROBLOX_ALLOWED_PLACE_IDS: "300",
  SITE_NOTIFY_SECRET: "site-notify-secret-abcdefgh",
};
const config = loadConfig(baseEnv);
const validBody = { discordId: "123456789012345678", title: "Hello", message: "A message" };

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.clearAllMocks();
});

async function buildApp(options: Omit<PortalRouteOptions, "config"> & { config?: Config } = {}): Promise<FastifyInstance> {
  const { config: routeConfig = config, ...handlers } = options;
  const app = await buildHttpServer(routeConfig);
  await app.register(portalRoutes({ config: routeConfig, ...handlers }));
  apps.push(app);
  return app;
}

describe("site notify endpoint", () => {
  it("rejects a missing or wrong secret before sending", async () => {
    const send = vi.fn();
    const app = await buildApp({ sendDirectMessage: send });
    const response = await app.inject({
      method: "POST",
      url: "/internal/notify",
      headers: { authorization: "Bearer wrong" },
      payload: validBody,
    });
    expect(response.statusCode).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("is disabled when no secret is configured", async () => {
    const disabled = loadConfig({ ...baseEnv, SITE_NOTIFY_SECRET: "" });
    const app = await buildApp({ config: disabled, sendDirectMessage: vi.fn() });
    const response = await app.inject({
      method: "POST",
      url: "/internal/notify",
      headers: { authorization: "Bearer anything" },
      payload: validBody,
    });
    expect(response.statusCode).toBe(503);
  });

  it("validates the payload", async () => {
    const send = vi.fn();
    const app = await buildApp({ sendDirectMessage: send });
    const response = await app.inject({
      method: "POST",
      url: "/internal/notify",
      headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
      payload: { discordId: "not-a-snowflake", title: "", message: "" },
    });
    expect(response.statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a DM for an authenticated, valid request", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    const app = await buildApp({ sendDirectMessage: send });
    const response = await app.inject({
      method: "POST",
      url: "/internal/notify",
      headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
      payload: validBody,
    });
    expect(response.statusCode).toBe(200);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ discordId: validBody.discordId, title: "Hello" }));
  });

  it("uses the uploader's Roblox username in a site notification", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    const resolveRobloxUsername = vi.fn().mockResolvedValue("MallBuilder");
    const app = await buildApp({ sendDirectMessage: send, resolveRobloxUsername });
    const response = await app.inject({
      method: "POST",
      url: "/internal/notify",
      headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
      payload: {
        ...validBody,
        message: "{{uploader}} uploaded A1.001.260718",
        uploaderDiscordId: "700413620319813684",
      },
    });
    expect(response.statusCode).toBe(200);
    expect(resolveRobloxUsername).toHaveBeenCalledWith("700413620319813684");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: "MallBuilder uploaded A1.001.260718" }));
  });

  it("returns the Roblox username for the authenticated portal", async () => {
    const resolveRobloxUsername = vi.fn().mockResolvedValue("MallBuilder");
    const app = await buildApp({ sendDirectMessage: vi.fn(), resolveRobloxUsername });
    const response = await app.inject({
      method: "GET",
      url: "/internal/roblox-username/700413620319813684",
      headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ username: "MallBuilder" });
    expect(resolveRobloxUsername).toHaveBeenCalledWith("700413620319813684");
  });

  it("returns verified members in the bot's guild for the authenticated portal", async () => {
    const listVerifiedGuildMembers = vi.fn().mockResolvedValue([
      { discordId: "700413620319813684", discordName: "Mall Builder", robloxUsername: "MallBuilder" },
    ]);
    const app = await buildApp({ sendDirectMessage: vi.fn(), listVerifiedGuildMembers });
    const response = await app.inject({
      method: "GET",
      url: "/internal/verified-members",
      headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ members: [{
      discordId: "700413620319813684", discordName: "Mall Builder", robloxUsername: "MallBuilder",
    }] });
    expect(listVerifiedGuildMembers).toHaveBeenCalledOnce();
  });

  it("does not list verified members without the portal secret", async () => {
    const listVerifiedGuildMembers = vi.fn();
    const app = await buildApp({ sendDirectMessage: vi.fn(), listVerifiedGuildMembers });
    const response = await app.inject({ method: "GET", url: "/internal/verified-members" });
    expect(response.statusCode).toBe(401);
    expect(listVerifiedGuildMembers).not.toHaveBeenCalled();
  });

  it("surfaces a closed-DM failure from the sender", async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, status: 422, error: "dms_closed" });
    const app = await buildApp({ sendDirectMessage: send });
    const response = await app.inject({
      method: "POST",
      url: "/internal/notify",
      headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
      payload: validBody,
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: "dms_closed" });
  });

  const notify = (app: FastifyInstance, payload: object) => app.inject({
    method: "POST",
    url: "/internal/notify",
    headers: { authorization: `Bearer ${baseEnv.SITE_NOTIFY_SECRET}` },
    payload,
  });

  it("passes fields and the button through, and names the uploader inside a field", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, recipientName: "Mall Boss" });
    const app = await buildApp({ sendDirectMessage: send, resolveRobloxUsername: async () => "Mall$&Builder" });
    const response = await notify(app, {
      ...validBody,
      url: "https://mall.example/stores/A1",
      buttonLabel: "Open in portal",
      uploaderDiscordId: "700413620319813684",
      fields: [{ name: "Store", value: "A1", inline: true }, { name: "Uploaded by", value: "{{uploader}}" }],
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "sent", recipientName: "Mall Boss" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      buttonLabel: "Open in portal",
      fields: [{ name: "Store", value: "A1", inline: true }, { name: "Uploaded by", value: "Mall$&Builder" }],
    }));
  });

  it("tells the site who a failed DM was meant for", async () => {
    const app = await buildApp({
      sendDirectMessage: async () => ({ ok: false, status: 422, error: "dms_closed", recipientName: "Mall Boss" }),
    });
    const response = await notify(app, validBody);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: "dms_closed", recipientName: "Mall Boss" });
  });

  it.each([
    ["a non-web link", { url: "javascript:alert(1)" }],
    ["an empty field", { fields: [{ name: "Reason", value: "" }] }],
    ["too many fields", { fields: Array.from({ length: 11 }, () => ({ name: "a", value: "b" })) }],
  ])("rejects %s", async (_what, extra) => {
    const send = vi.fn();
    const app = await buildApp({ sendDirectMessage: send });
    expect((await notify(app, { ...validBody, ...extra })).statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("site DM layout", () => {
  const base = { discordId: "123456789012345678", title: "Hello", message: "A message" };

  it("renders the original payload as a plain embed", () => {
    const { embeds, components } = renderDirectMessage(base);
    expect(embeds[0]!.toJSON()).toEqual({ title: "Hello", description: "A message" });
    expect(components).toEqual([]);
  });

  it("adds fields and a link button", () => {
    const { embeds, components } = renderDirectMessage({
      ...base, url: "https://mall.example/stores/A1", buttonLabel: "Open in portal", fields: [{ name: "Store", value: "A1" }],
    });
    expect(embeds[0]!.toJSON().fields).toEqual([{ name: "Store", value: "A1", inline: false }]);
    expect(components[0]!.toJSON().components[0]).toMatchObject({ label: "Open in portal", url: "https://mall.example/stores/A1" });
  });

  it("draws no button without a link", () => {
    expect(renderDirectMessage({ ...base, buttonLabel: "Open in portal" }).components).toEqual([]);
  });
});
