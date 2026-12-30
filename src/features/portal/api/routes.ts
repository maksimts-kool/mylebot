import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { Config } from "../../../core/config.js";
import { describeRequest, secretMatches } from "../../../core/http.js";

const UPLOADER = "{{uploader}}";

// Payload for the store-owners site's DM notification endpoint.
const notifySchema = z.object({
  discordId: z.string().regex(/^\d{5,25}$/, "discordId must be a Discord snowflake"),
  title: z.string().min(1).max(256),
  message: z.string().min(1).max(2000),
  // When the message or a field value contains {{uploader}}, the bot resolves
  // this Discord ID through Bloxlink and substitutes the Roblox username
  // (without rank).
  uploaderDiscordId: z.string().regex(/^\d{5,25}$/, "uploaderDiscordId must be a Discord snowflake").optional(),
  color: z.number().int().min(0).max(0xffffff).optional(),
  // Opens the page the DM is about: the title links to it, and so does the button.
  url: z.url({ protocol: /^https?$/ }).optional(),
  // Facts about the store or file, shown as a block under the message.
  fields: z.array(z.object({
    name: z.string().min(1).max(256),
    value: z.string().min(1).max(1024),
    inline: z.boolean().optional(),
  })).max(10).optional(),
  // Label of the link button under the DM. Ignored without a url.
  buttonLabel: z.string().min(1).max(80).optional(),
});

export type DirectMessageInput = z.infer<typeof notifySchema>;
/** `recipientName` is the Discord name the DM went to, for the site's own log. */
export type DirectMessageResult =
  | { ok: true; recipientName?: string }
  | { ok: false; status?: number; error?: string; recipientName?: string };
export type SendDirectMessage = (input: DirectMessageInput) => Promise<DirectMessageResult>;
export type ResolveRobloxUsername = (discordId: string) => Promise<string | null>;
export interface VerifiedGuildMember {
  discordId: string;
  discordName: string;
  robloxUsername: string | null;
}
/** `null` when Discord could not be asked, which is not the same as having no members. */
export type ListVerifiedGuildMembers = () => Promise<VerifiedGuildMember[] | null>;

export type PortalRouteOptions = {
  config: Config;
  sendDirectMessage?: SendDirectMessage;
  resolveRobloxUsername?: ResolveRobloxUsername;
  listVerifiedGuildMembers?: ListVerifiedGuildMembers;
};

/**
 * The store-owners portal surface. Every route is gated on SITE_NOTIFY_SECRET,
 * and returns 503 rather than 401 when the integration is switched off entirely.
 */
export function portalRoutes({
  config,
  sendDirectMessage = async () => ({ ok: false, status: 503, error: "not_configured" }),
  resolveRobloxUsername = async () => null,
  listVerifiedGuildMembers = async () => [],
}: PortalRouteOptions): FastifyPluginAsync {
  return async (app) => {
    // Internal endpoint used by the store-owners site to DM a Discord user. This
    // half answers it; the bot half sends the DM. Authenticated with a shared secret.
    app.post("/internal/notify", async (request, reply) => {
      if (!config.SITE_NOTIFY_SECRET) return reply.code(503).send({ error: "notify_disabled" });
      if (!secretMatches(request.headers.authorization, config.SITE_NOTIFY_SECRET)) {
        return reply.code(401).send({ error: "invalid_authentication" });
      }
      const input = notifySchema.parse(request.body);
      const namesUploader = [input.message, ...(input.fields ?? []).map((field) => field.value)]
        .some((text) => text.includes(UPLOADER));
      const uploaderName = (input.uploaderDiscordId && namesUploader
        ? await resolveRobloxUsername(input.uploaderDiscordId)
        : null) ?? "A store owner";
      const result = await sendDirectMessage({
        ...input,
        message: input.message.replaceAll(UPLOADER, () => uploaderName),
        ...(input.fields
          ? { fields: input.fields.map((field) => ({ ...field, value: field.value.replaceAll(UPLOADER, () => uploaderName) })) }
          : {}),
      });
      const recipient = result.recipientName ? { recipientName: result.recipientName } : {};
      if (!result.ok) {
        describeRequest(request, { did: `could not send the DM (${result.error ?? "dm_failed"})` });
        return reply.code(result.status ?? 502).send({ error: result.error ?? "dm_failed", ...recipient });
      }
      describeRequest(request, { did: `sent the DM "${input.title}"` });
      return reply.code(200).send({ status: "sent", ...recipient });
    });

    // Internal lookup for the store-owners portal. The value is a Roblox username
    // only; rank and Discord account details are intentionally never returned.
    app.get<{ Params: { discordId: string } }>("/internal/roblox-username/:discordId", async (request, reply) => {
      if (!config.SITE_NOTIFY_SECRET) return reply.code(503).send({ error: "notify_disabled" });
      if (!secretMatches(request.headers.authorization, config.SITE_NOTIFY_SECRET)) {
        return reply.code(401).send({ error: "invalid_authentication" });
      }
      const { discordId } = z.object({ discordId: z.string().regex(/^\d{5,25}$/) }).parse(request.params);
      const username = await resolveRobloxUsername(discordId);
      describeRequest(request, { did: username ? `resolved to ${username}` : "no linked Roblox account", routine: true });
      return reply.code(200).send({ username });
    });

    // Authenticated owner-picker data for the store-owners portal. The bot only
    // returns Bloxlink-verified members who currently belong to its own guild.
    // An outage answers 503, so the site never mistakes it for an empty guild.
    app.get("/internal/verified-members", async (request, reply) => {
      if (!config.SITE_NOTIFY_SECRET) return reply.code(503).send({ error: "notify_disabled" });
      if (!secretMatches(request.headers.authorization, config.SITE_NOTIFY_SECRET)) {
        return reply.code(401).send({ error: "invalid_authentication" });
      }
      const members = await listVerifiedGuildMembers();
      if (!members) {
        describeRequest(request, { did: "could not list the verified members (discord_not_ready)" });
        return reply.code(503).send({ error: "discord_not_ready" });
      }
      describeRequest(request, { did: `listed ${members.length} verified ${members.length === 1 ? "member" : "members"}`, routine: true });
      return reply.code(200).send({ members });
    });
  };
}
