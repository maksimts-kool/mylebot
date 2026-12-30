import type { Config } from "../core/config.js";
import type { Logger } from "../core/logger.js";

type GroupRole = { group?: { id?: number }; role?: { name?: string; rank?: number } };

/** How long a looked-up rank is trusted. A promotion takes effect within this. */
const CACHE_MS = 5 * 60 * 1000;

export type GroupRank = { rankNumber: number; rankName: string };

/** What Roblox answered: a rank, `null` for not in the group, or `unknown` when it did not say. */
type Lookup = GroupRank | null | "unknown";

/**
 * Somebody's rank in the staff group, read straight from Roblox.
 *
 * The game never needs it: it already knows the rank of whoever is playing.
 * This is for people who are not in the game — somebody pressing a button in
 * Discord, whose authority has to be resolved through Bloxlink and then through
 * the group, and somebody who may have left the staff team altogether.
 */
export class GroupRankService {
  private readonly cache = new Map<string, { expiresAt: number; value: Lookup }>();

  constructor(private readonly config: Config, private readonly log: Logger) {}

  /** Their rank, or null when they have none or Roblox could not say. */
  async forUser(robloxUserId: bigint): Promise<GroupRank | null> {
    const rank = await this.lookUp(robloxUserId);
    return rank === "unknown" ? null : rank;
  }

  /** Their rank number, 0 when they are not in the group, or null when Roblox could not say. */
  async rankNumber(robloxUserId: bigint): Promise<number | null> {
    const rank = await this.lookUp(robloxUserId);
    return rank === "unknown" ? null : rank?.rankNumber ?? 0;
  }

  private async lookUp(robloxUserId: bigint): Promise<Lookup> {
    const key = robloxUserId.toString();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const value = await this.fetch(robloxUserId);
    this.cache.set(key, { value, expiresAt: Date.now() + CACHE_MS });
    return value;
  }

  private async fetch(robloxUserId: bigint): Promise<Lookup> {
    try {
      const response = await fetch(`https://groups.roblox.com/v1/users/${robloxUserId}/groups/roles`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        this.log.warn({ status: response.status, robloxUserId: robloxUserId.toString() }, "Roblox turned down a group rank lookup");
        return "unknown";
      }
      const body = await response.json() as { data?: GroupRole[] };
      const groupId = Number(this.config.ROBLOX_GROUP_ID);
      // Only a list without the group in it says they are not a member.
      if (!Array.isArray(body.data)) return "unknown";
      const membership = body.data.find((entry) => entry.group?.id === groupId);
      if (!membership) return null;
      const rankNumber = membership.role?.rank;
      if (typeof rankNumber !== "number") return "unknown";
      return { rankNumber, rankName: membership.role?.name ?? `Rank ${rankNumber}` };
    } catch (error) {
      this.log.warn({ err: error, robloxUserId: robloxUserId.toString() }, "Group rank lookup failed");
      return "unknown";
    }
  }
}
