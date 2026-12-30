import type { Config } from "../../../core/config.js";
import type { Db } from "../../../core/db.js";
import { errorType } from "../../../core/errors.js";
import { LinkUnavailableError } from "../../../core/link.js";
import type { Logger } from "../../../core/logger.js";
import type { BloxlinkService } from "../../../shared/bloxlink.js";
import type { GroupRankService } from "../../../shared/group-rank.js";
import type { PermissionRoleService } from "../../../shared/permission-roles.js";
import { PermissionLevel } from "../../../shared/permissions.js";
import type { RuntimeSettingsService } from "../../../shared/runtime-settings.js";
import { formerStaffRemovalDue } from "../domain/policy.js";
import type { SessionsBotPort } from "../link.js";
import type { SessionService } from "./session-service.js";

/**
 * How many shifts' messages one call to the bot takes down. Discord limits
 * deletions of old messages hard, and a call has to finish within the link's
 * timeout.
 */
export const REMOVAL_BATCH = 5;

export type FormerStaffDeps = {
  db: Db;
  config: Config;
  settings: Pick<RuntimeSettingsService, "get">;
  bloxlink: Pick<BloxlinkService, "linkedDiscord">;
  ranks: Pick<GroupRankService, "rankNumber">;
  roles: Pick<PermissionRoleService, "list" | "levelFor">;
  sessions: Pick<SessionService, "purgeFormerStaff">;
  discord: Pick<SessionsBotPort, "memberAccess" | "removeMessages">;
  log: Logger;
};

/**
 * Removes everything the tracker holds about people who are no longer staff.
 *
 * The game never reports somebody below the tracked rank, so nothing would
 * ever say that a person left; this asks. Both sources have to agree: a group
 * rank below the minimum (not in the group is rank 0) *and* Discord access
 * below Staff. An answer that could not be had is never read as "no", and the
 * removal waits out a grace period, because there is no undoing it.
 */
export class FormerStaffService {
  constructor(private readonly deps: FormerStaffDeps) {}

  /** One pass over everybody tracked and not on shift. Returns how many people were removed. */
  async run(now = new Date()): Promise<number> {
    const { db, config, settings, roles, log } = this.deps;
    if (!config.DISCORD_GUILD_ID || !(await settings.get()).trackingEnabled) return 0;
    // With no Staff role configured, everybody would look like they lost theirs.
    if (!(await roles.list()).some(({ level }) => level >= PermissionLevel.STAFF)) return 0;

    const people = await db.identity.findMany({
      where: { sessions: { none: { state: { not: "ENDED" }, deletedAt: null } } },
      select: { id: true, robloxUserId: true, robloxUsername: true, formerStaffSince: true },
    });
    let removed = 0;
    for (const person of people) {
      try {
        const former = await this.isFormerStaff(person.robloxUserId);
        if (former === null) continue;
        if (!former) {
          if (person.formerStaffSince) await this.mark(person.id, null);
        } else if (!person.formerStaffSince) {
          await this.mark(person.id, now);
        } else if (formerStaffRemovalDue(person.formerStaffSince, now) && await this.remove(person)) {
          removed += 1;
          log.info({ actor: person.robloxUsername }, "Removed all session data; no longer staff");
        }
      } catch (error) {
        // Everybody after this would fail the same way; the next pass picks it up.
        if (error instanceof LinkUnavailableError) break;
        log.error({ err: error, errorType: errorType(error), actor: person.robloxUsername }, "Former staff check failed");
      }
    }
    return removed;
  }

  /** `null` when Roblox or Bloxlink could not say, which decides nothing. */
  private async isFormerStaff(robloxUserId: bigint): Promise<boolean | null> {
    const { config, bloxlink, ranks, roles, discord } = this.deps;
    const rank = await ranks.rankNumber(robloxUserId);
    if (rank === null) return null;
    if (rank >= config.ROBLOX_MIN_RANK) return false;

    const linked = await bloxlink.linkedDiscord(robloxUserId);
    if (!linked.known) return null;
    if (!linked.discordUserId) return true;
    const member = await discord.memberAccess(linked.discordUserId);
    if (!member) return true;
    if (member.administrator) return false;
    return await roles.levelFor(member.roleIds) < PermissionLevel.STAFF;
  }

  private async mark(identityId: string, since: Date | null): Promise<void> {
    await this.deps.db.identity.update({ where: { id: identityId }, data: { formerStaffSince: since } });
  }

  /**
   * Messages first, a few shifts at a time, forgetting each batch once it is
   * down: a bot that goes away part-way leaves the rest on record for the next
   * pass instead of orphaning it. The rows go last.
   */
  private async remove(person: { id: string; robloxUserId: bigint }): Promise<boolean> {
    const { db, discord, sessions } = this.deps;
    for (;;) {
      const shown = await db.session.findMany({
        where: { identityId: person.id, OR: [{ discordMessage: { isNot: null } }, { announcement: { isNot: null } }] },
        select: {
          id: true,
          discordMessage: { select: { channelId: true, messageId: true } },
          announcement: { select: { channelId: true, messageId: true } },
        },
        take: REMOVAL_BATCH,
      });
      if (!shown.length) break;
      await discord.removeMessages(shown.flatMap(({ discordMessage, announcement }) =>
        [discordMessage, announcement].filter((message) => message !== null)));
      const sessionId = { in: shown.map(({ id }) => id) };
      await db.discordMessage.deleteMany({ where: { sessionId } });
      await db.sessionAnnouncement.deleteMany({ where: { sessionId } });
    }
    return sessions.purgeFormerStaff(person.robloxUserId);
  }
}
