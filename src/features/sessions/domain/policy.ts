import type { SegmentLike } from "./accounting.js";
import { totalsForPeriod } from "./accounting.js";

export const MINIMUM_SESSION_MILLISECONDS = 60_000;

/**
 * The sweep runs every 15 seconds. A live session this far past its heartbeat
 * deadline means the sweep is not closing it.
 */
export const SWEEP_GRACE_MS = 60_000;

/**
 * How long a staff-chat announcement stays up once its shift is over. The
 * announcement is a notification, not a record — the logs channel keeps the
 * permanent copy — so it is taken down shortly after the shift settles instead
 * of accumulating in the channel staff actually talk in.
 */
export const ANNOUNCEMENT_RETENTION_MILLISECONDS = 5 * 60_000;

/**
 * How long somebody has to have stopped being staff before everything held
 * about them is deleted. Leaving the group by mistake, or a role that drops off
 * for an hour, must not cost anybody their history.
 */
export const FORMER_STAFF_GRACE_MILLISECONDS = 24 * 60 * 60_000;

export function formerStaffRemovalDue(since: Date, now: Date): boolean {
  return now.getTime() - since.getTime() >= FORMER_STAFF_GRACE_MILLISECONDS;
}

/**
 * How far back the pass that runs when the bot's gateway comes up re-renders
 * finished session records.
 *
 * A finished record can only be out of date in Discord if its session changed
 * while the bot could not show it: the server half ended the shift during a bot
 * outage, or the startup sweep ended it before the gateway was ready. Either
 * way the row was written then, so its `updatedAt` says so. Re-editing every
 * record on file on each restart bought nothing but a burst of Discord calls;
 * a bot outage longer than this is what the narrower pass gives up.
 */
export const RESTORE_WINDOW_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** Finished sessions changed at or after this instant are re-rendered on startup. */
export function restoreCutoff(now = new Date()): Date {
  return new Date(now.getTime() - RESTORE_WINDOW_MILLISECONDS);
}

/** A session's announcement only counts the shift's own outcome, never a later edit. */
export type AnnouncementTimingLike = {
  endedAt: Date | null;
  deletedAt: Date | null;
};

/**
 * The instant a shift's announcement stopped changing: when the shift ended,
 * or when a still-running shift was removed. `null` while it is still live.
 */
export function announcementSettledAt(session: AnnouncementTimingLike): Date | null {
  return session.endedAt ?? session.deletedAt;
}

/** Announcements settled at or before this instant are due to be taken down. */
export function announcementRetentionCutoff(now = new Date()): Date {
  return new Date(now.getTime() - ANNOUNCEMENT_RETENTION_MILLISECONDS);
}

/**
 * True once a settled announcement has outlived its retention. The publisher
 * checks this too, so a refresh cannot repost an announcement the cleanup has
 * already taken down.
 */
export function announcementRetentionElapsed(session: AnnouncementTimingLike, now = new Date()): boolean {
  const settledAt = announcementSettledAt(session);
  return settledAt !== null && settledAt.getTime() <= announcementRetentionCutoff(now).getTime();
}

export type SessionTimingLike = {
  startedAt: Date;
  endedAt: Date | null;
  segments: SegmentLike[];
};

export function recordedTimeMeetsSessionMinimum(active: number | bigint, inactive: number | bigint): boolean {
  return BigInt(active) + BigInt(inactive) >= BigInt(MINIMUM_SESSION_MILLISECONDS);
}

export function sessionMeetsMinimum(session: SessionTimingLike, now = new Date()): boolean {
  const end = session.endedAt ?? now;
  return totalsForPeriod(session.segments, session.startedAt, end, end).totalMs >= MINIMUM_SESSION_MILLISECONDS;
}
