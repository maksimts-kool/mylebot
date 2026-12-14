import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { normalizeTaigaTags } from "./mapping.js";

/**
 * Taiga signs the raw POST body with HMAC-SHA1 under the webhook's secret key
 * and sends the hex digest in X-TAIGA-WEBHOOK-SIGNATURE.
 */
export function verifyTaigaSignature(rawBody: string, signature: string | undefined, secret: string): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha1", secret).update(rawBody, "utf8").digest("hex");
  const supplied = Buffer.from(signature.trim().toLowerCase());
  const expectedBuffer = Buffer.from(expected);
  return supplied.length === expectedBuffer.length && timingSafeEqual(supplied, expectedBuffer);
}

/**
 * Taiga retries deliveries and has no delivery ID, so the body itself is the
 * idempotency key: a retry repeats it byte for byte, while two genuine events
 * always differ in at least their `date`.
 */
export function webhookFingerprint(rawBody: string): string {
  return createHash("sha256").update(rawBody, "utf8").digest("hex");
}

const taigaUser = z.object({
  id: z.number().optional(),
  username: z.string().optional(),
  full_name: z.string().optional(),
}).loose();

const taigaStatus = z.object({
  id: z.number().optional(),
  name: z.string().optional(),
  is_closed: z.boolean().optional(),
}).loose();

const taigaObject = z.object({
  id: z.number(),
  ref: z.number().optional(),
  subject: z.string().optional(),
  description: z.string().nullable().optional(),
  tags: z.array(z.unknown()).nullable().optional(),
  owner: z.union([taigaUser, z.number()]).nullable().optional(),
  status: taigaStatus.optional(),
  is_closed: z.boolean().optional(),
  /** On task deliveries: the story the task belongs to. */
  user_story: z.union([z.number(), z.object({ id: z.number() }).loose()]).nullable().optional(),
  permalink: z.string().optional(),
  project: z.object({ id: z.number().optional(), name: z.string().optional() }).loose().optional(),
}).loose();

export const taigaWebhookSchema = z.object({
  action: z.enum(["create", "change", "delete", "test"]),
  type: z.string(),
  by: taigaUser.optional(),
  date: z.string().optional(),
  data: taigaObject,
  change: z.object({
    diff: z.record(z.string(), z.unknown()).optional(),
    comment: z.string().nullable().optional(),
    edit_comment_date: z.string().nullable().optional(),
    delete_comment_date: z.string().nullable().optional(),
  }).loose().optional(),
}).loose();

export type TaigaWebhookPayload = z.infer<typeof taigaWebhookSchema>;

/**
 * The column the object is in *now*. The `change.diff` is only a description of
 * what moved; `data.status` is the authoritative current state, which also makes
 * a replayed delivery converge on the right answer.
 */
export function currentColumn(payload: TaigaWebhookPayload): string | null {
  const name = payload.data.status?.name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

/** Whether a change payload actually touched the kanban column. */
export function changedColumn(payload: TaigaWebhookPayload): boolean {
  return Boolean(payload.change?.diff && "status" in payload.change.diff);
}

/** The story a task delivery belongs to, or null for a task outside any story. */
export function taskStoryId(payload: TaigaWebhookPayload): number | null {
  const story = payload.data.user_story;
  if (typeof story === "number") return story;
  return story?.id ?? null;
}

export function storyTags(payload: TaigaWebhookPayload): string[] {
  return normalizeTaigaTags(payload.data.tags);
}

/** Who to name for a delivery: whoever acted, else the object's owner. */
export function webhookActorName(payload: TaigaWebhookPayload): string {
  const owner = typeof payload.data.owner === "object" ? payload.data.owner : null;
  const names = [payload.by?.full_name, payload.by?.username, owner?.full_name, owner?.username];
  return names.map((name) => name?.trim()).find(Boolean) ?? "Taiga";
}

/** A freshly written comment, as opposed to an edit or removal of an old one. */
export function hasNewComment(payload: TaigaWebhookPayload): boolean {
  if (payload.action !== "change" || !payload.change?.comment?.trim()) return false;
  return !payload.change.delete_comment_date && !payload.change.edit_comment_date;
}
