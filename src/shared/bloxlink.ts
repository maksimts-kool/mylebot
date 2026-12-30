import type { Config } from "../core/config.js";
import type { Db } from "../core/db.js";
import { appLogger } from "../core/logger.js";
import type { RobloxMapping } from "./server-port.js";

const ROBLOX_MAPPING_CACHE_MS = 10 * 60 * 1_000;

/** Every line from here is about a Roblox/Discord identity lookup. */
function log() {
  return appLogger().child({ category: "discord" });
}

export class BloxlinkService {
  private readonly robloxMappingCache = new Map<string, { expiresAt: number; value: RobloxMapping }>();
  private readonly robloxMappingRequests = new Map<string, Promise<RobloxMapping | null>>();

  constructor(private readonly db: Db, private readonly config: Config) {}

  private async request(url: string): Promise<Response> {
    return fetch(url, {
      headers: { Authorization: this.config.BLOXLINK_API_KEY },
      signal: AbortSignal.timeout(5_000),
    });
  }

  /** Resolve a Roblox username when Bloxlink supplies only a numeric user ID. */
  private async usernameForRobloxId(robloxUserId: string): Promise<string | null> {
    try {
      const response = await fetch(`https://users.roblox.com/v1/users/${encodeURIComponent(robloxUserId)}`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        log().warn({ status: response.status, robloxUserId }, "Roblox turned down a username lookup");
        return null;
      }
      const body = await response.json() as { name?: unknown };
      return typeof body.name === "string" && body.name.trim() ? body.name.trim() : null;
    } catch (error) {
      log().warn({ err: error, robloxUserId }, "Roblox username lookup failed");
      return null;
    }
  }

  async discordForRoblox(robloxUserId: bigint): Promise<string | null> {
    return (await this.linkedDiscord(robloxUserId)).discordUserId;
  }

  /**
   * The Discord account linked to a Roblox one. `known` tells "nobody is
   * linked" apart from "Bloxlink could not be asked", for callers that would
   * act on there being nobody.
   */
  async linkedDiscord(robloxUserId: bigint): Promise<{ discordUserId: string | null; known: boolean }> {
    const identity = await this.db.identity.findUnique({ where: { robloxUserId } });
    const cacheIsFresh = identity?.mappingCheckedAt && Date.now() - identity.mappingCheckedAt.getTime() < 24 * 60 * 60 * 1000;
    if (cacheIsFresh) return { discordUserId: identity.discordUserId, known: true };
    const recorded = identity?.discordUserId ?? null;
    if (!this.config.BLOXLINK_API_KEY || !this.config.DISCORD_GUILD_ID) return { discordUserId: recorded, known: recorded !== null };

    try {
      const url = `${this.config.BLOXLINK_BASE_URL}/guilds/${this.config.DISCORD_GUILD_ID}/roblox-to-discord/${robloxUserId}`;
      const response = await this.request(url);
      if (!response.ok) {
        log().warn({ status: response.status, robloxUserId: robloxUserId.toString() }, "Bloxlink turned down a Roblox-to-Discord lookup");
        // Not found is an answer: Bloxlink has no account linked to them.
        return { discordUserId: recorded, known: recorded !== null || response.status === 404 };
      }
      const body = await response.json() as { discordIDs?: string[] };
      const discordUserId = body.discordIDs?.[0] ?? null;
      await this.db.identity.update({ where: { robloxUserId }, data: { discordUserId, mappingCheckedAt: new Date() } });
      return { discordUserId, known: true };
    } catch (error) {
      log().warn({ err: error, robloxUserId: robloxUserId.toString() }, "Bloxlink Roblox-to-Discord lookup failed");
      return { discordUserId: recorded, known: recorded !== null };
    }
  }

  async robloxForDiscord(discordUserId: string): Promise<RobloxMapping | null> {
    const cached = await this.db.identity.findFirst({ where: { discordUserId } });
    if (cached) return { userId: cached.robloxUserId, username: cached.robloxUsername };
    const cachedMapping = this.robloxMappingCache.get(discordUserId);
    if (cachedMapping && cachedMapping.expiresAt > Date.now()) return cachedMapping.value;
    const pending = this.robloxMappingRequests.get(discordUserId);
    if (pending) return pending;

    const request = this.fetchRobloxForDiscord(discordUserId);
    this.robloxMappingRequests.set(discordUserId, request);
    try {
      const mapping = await request;
      if (mapping) {
        this.robloxMappingCache.set(discordUserId, {
          value: mapping,
          expiresAt: Date.now() + ROBLOX_MAPPING_CACHE_MS,
        });
      }
      return mapping;
    } finally {
      this.robloxMappingRequests.delete(discordUserId);
    }
  }

  private async fetchRobloxForDiscord(discordUserId: string): Promise<RobloxMapping | null> {
    if (!this.config.BLOXLINK_API_KEY || !this.config.DISCORD_GUILD_ID) return null;
    try {
      const url = `${this.config.BLOXLINK_BASE_URL}/guilds/${this.config.DISCORD_GUILD_ID}/discord-to-roblox/${discordUserId}`;
      const response = await this.request(url);
      if (!response.ok) {
        log().warn({ status: response.status, discordUserId }, "Bloxlink turned down a Discord-to-Roblox lookup");
        return null;
      }
      const body = await response.json() as {
        robloxID?: string | number;
        resolved?: { roblox?: { id?: string | number; name?: string } };
      };
      const rawId = body.robloxID ?? body.resolved?.roblox?.id;
      if (rawId === undefined || rawId === null) return null;
      const id = String(rawId);
      if (!/^\d+$/.test(id)) return null;
      const username = body.resolved?.roblox?.name?.trim() || await this.usernameForRobloxId(id);
      return { userId: BigInt(id), username: username ?? `Roblox ${id}` };
    } catch (error) {
      log().warn({ err: error, discordUserId }, "Bloxlink Discord-to-Roblox lookup failed");
      return null;
    }
  }
}
