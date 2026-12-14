import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  changedColumn, currentColumn, hasNewComment, storyTags, taigaWebhookSchema, taskStoryId, verifyTaigaSignature,
  webhookActorName, webhookFingerprint,
} from "../../src/features/taiga/domain/webhook.js";

const SECRET = "taiga-webhook-secret";

function sign(body: string, secret = SECRET): string {
  return createHmac("sha1", secret).update(body, "utf8").digest("hex");
}

const changePayload = {
  action: "change",
  type: "userstory",
  by: { id: 7, username: "maksimts", full_name: "Maksim" },
  date: "2026-07-24T18:00:00.000Z",
  data: {
    id: 4321,
    ref: 12,
    subject: "Elevator doors close too fast",
    status: { id: 3, name: "In progress", is_closed: false },
    project: { id: 1, name: "My Lifts" },
  },
  change: { diff: { status: { from: "Planned", to: "In progress" } } },
};

describe("webhook signature", () => {
  it("accepts a body signed with the shared secret", () => {
    const body = JSON.stringify(changePayload);
    expect(verifyTaigaSignature(body, sign(body), SECRET)).toBe(true);
  });

  it("rejects a signature from a different secret", () => {
    const body = JSON.stringify(changePayload);
    expect(verifyTaigaSignature(body, sign(body, "someone-else"), SECRET)).toBe(false);
  });

  it("rejects a body that was altered after signing", () => {
    const body = JSON.stringify(changePayload);
    const signature = sign(body);
    expect(verifyTaigaSignature(`${body} `, signature, SECRET)).toBe(false);
  });

  it("rejects a missing signature or an unconfigured secret", () => {
    const body = JSON.stringify(changePayload);
    expect(verifyTaigaSignature(body, undefined, SECRET)).toBe(false);
    expect(verifyTaigaSignature(body, sign(body), "")).toBe(false);
  });

  it("ignores signature casing and padding", () => {
    const body = JSON.stringify(changePayload);
    expect(verifyTaigaSignature(body, ` ${sign(body).toUpperCase()} `, SECRET)).toBe(true);
  });
});

describe("delivery fingerprint", () => {
  it("is stable for a byte-identical retry", () => {
    const body = JSON.stringify(changePayload);
    expect(webhookFingerprint(body)).toBe(webhookFingerprint(body));
  });

  it("differs for two genuine events", () => {
    const later = JSON.stringify({ ...changePayload, date: "2026-07-24T18:05:00.000Z" });
    expect(webhookFingerprint(JSON.stringify(changePayload))).not.toBe(webhookFingerprint(later));
  });
});

describe("payload parsing", () => {
  it("parses a column change and reads the current column, not the diff", () => {
    const parsed = taigaWebhookSchema.parse(changePayload);
    expect(parsed.action).toBe("change");
    expect(currentColumn(parsed)).toBe("In progress");
    expect(changedColumn(parsed)).toBe(true);
  });

  it("reports no column change when something else was edited", () => {
    const parsed = taigaWebhookSchema.parse({
      ...changePayload,
      change: { diff: { subject: { from: "a", to: "b" } } },
    });
    expect(changedColumn(parsed)).toBe(false);
  });

  it("parses create, delete and test deliveries", () => {
    expect(taigaWebhookSchema.parse({ ...changePayload, action: "create", change: undefined }).action).toBe("create");
    expect(taigaWebhookSchema.parse({ ...changePayload, action: "delete", change: undefined }).action).toBe("delete");
    expect(taigaWebhookSchema.parse({ action: "test", type: "test", data: { id: 1 } }).action).toBe("test");
  });

  it("parses an epic payload and keeps its closed flag", () => {
    const parsed = taigaWebhookSchema.parse({
      action: "change",
      type: "epic",
      data: { id: 9, ref: 2, subject: "Version 1.4", status: { id: 5, name: "Closed", is_closed: true } },
    });
    expect(parsed.type).toBe("epic");
    expect(parsed.data.status?.is_closed).toBe(true);
  });

  it("keeps unknown fields instead of failing on them", () => {
    const parsed = taigaWebhookSchema.parse({ ...changePayload, future_field: "value" });
    expect(parsed).toMatchObject({ future_field: "value" });
  });

  it("rejects a payload with no object id or an unknown action", () => {
    expect(taigaWebhookSchema.safeParse({ action: "change", type: "userstory", data: {} }).success).toBe(false);
    expect(taigaWebhookSchema.safeParse({ action: "exploded", type: "userstory", data: { id: 1 } }).success).toBe(false);
  });

  it("accepts null description, tags and comment", () => {
    const parsed = taigaWebhookSchema.parse({
      ...changePayload,
      data: { ...changePayload.data, description: null, tags: null },
      change: { comment: null },
    });
    expect(parsed.data.description).toBeNull();
    expect(storyTags(parsed)).toEqual([]);
    expect(hasNewComment(parsed)).toBe(false);
  });

  it("has no column when the object carries no status", () => {
    const parsed = taigaWebhookSchema.parse({ action: "delete", type: "userstory", data: { id: 4321 } });
    expect(currentColumn(parsed)).toBeNull();
  });
});

describe("story details in a payload", () => {
  const parse = (data: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
    taigaWebhookSchema.parse({ action: "create", type: "userstory", data: { id: 1, ...data }, ...rest });

  it("reads tags in either shape, and none when absent", () => {
    expect(storyTags(parse({ tags: ["bug", ["ui", "#fff"]] }))).toEqual(["bug", "ui"]);
    expect(storyTags(parse({}))).toEqual([]);
  });

  it("names whoever acted, preferring the full name", () => {
    const owner = { full_name: "Owner Person" };
    expect(webhookActorName(parse({ owner }, { by: { full_name: " Maksim ", username: "maksimts" } }))).toBe("Maksim");
    expect(webhookActorName(parse({ owner }, { by: { full_name: "  ", username: "maksimts" } }))).toBe("maksimts");
  });

  it("falls back to the owner, then to Taiga", () => {
    expect(webhookActorName(parse({ owner: { full_name: "Owner Person", username: "own" } }))).toBe("Owner Person");
    expect(webhookActorName(parse({ owner: { username: "own" } }))).toBe("own");
    expect(webhookActorName(parse({ owner: 7 }))).toBe("Taiga");
    expect(webhookActorName(parse({ owner: null }))).toBe("Taiga");
    expect(webhookActorName(parse({}))).toBe("Taiga");
  });
});

describe("comment detection", () => {
  const withChange = (change: Record<string, unknown>, action = "change") =>
    hasNewComment(taigaWebhookSchema.parse({ ...changePayload, action, change }));

  it("spots a new comment", () => {
    expect(withChange({ comment: "Looking into it", edit_comment_date: null, delete_comment_date: null })).toBe(true);
  });

  it("ignores blank and missing comments", () => {
    expect(withChange({ comment: "  " })).toBe(false);
    expect(withChange({ diff: {} })).toBe(false);
  });

  it("ignores edits and deletions of an old comment", () => {
    expect(withChange({ comment: "x", edit_comment_date: "2026-07-24T18:00:00Z" })).toBe(false);
    expect(withChange({ comment: "x", delete_comment_date: "2026-07-24T18:00:00Z" })).toBe(false);
  });

  it("only counts change deliveries", () => {
    expect(withChange({ comment: "x" }, "create")).toBe(false);
    expect(withChange({ comment: "x" }, "delete")).toBe(false);
  });
});

describe("task deliveries", () => {
  const parse = (data: Record<string, unknown>) =>
    taigaWebhookSchema.parse({ action: "change", type: "task", data: { id: 1, ...data } });

  it("finds the story whether it is a number or an object", () => {
    expect(taskStoryId(parse({ user_story: 77 }))).toBe(77);
    expect(taskStoryId(parse({ user_story: { id: 77, ref: 3, subject: "Doors" } }))).toBe(77);
  });

  it("has none for a task outside any story", () => {
    expect(taskStoryId(parse({ user_story: null }))).toBeNull();
    expect(taskStoryId(parse({}))).toBeNull();
  });
});
