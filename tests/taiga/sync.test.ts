import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { LinkUnavailableError } from "../../src/core/link.js";
import { createLogger } from "../../src/core/logger.js";
import type { TaigaBotPort } from "../../src/features/taiga/link.js";
import { TaigaSyncService } from "../../src/features/taiga/service/taiga-sync.js";

const silent = createLogger({ service: "test", level: "silent" });

const card = {
  id: "card-1",
  taigaStoryId: 77,
  taigaRef: 12,
  guildId: "guild",
  channelId: "bug-forum",
  threadId: "thread-1",
  kind: "BUG",
  title: "The lift is stuck",
  statusName: "Suggested",
  authorDiscordId: "42",
  authorName: "wolfik",
  declinedAt: null,
  deleting: false,
};

function syncWith(discord: Partial<TaigaBotPort>) {
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...card, ...data }));
  const db = {
    taigaWebhookDelivery: { create: vi.fn().mockResolvedValue({}) },
    taigaCard: { findUnique: vi.fn().mockResolvedValue(card), update },
  };
  const settings = {
    get: vi.fn().mockResolvedValue({ enabled: true, notificationChannelId: "notify", bugForumChannelId: "bug-forum", suggestionForumChannelId: "s" }),
  };
  const taiga = { storyUrl: (ref: number) => `https://tree.taiga.io/us/${ref}`, epicUrl: () => "" };
  const port: TaigaBotPort = {
    readForumPost: vi.fn(),
    applyPostState: vi.fn().mockResolvedValue(undefined),
    createForumPost: vi.fn(),
    postCardComment: vi.fn(),
    notify: vi.fn().mockResolvedValue(undefined),
    ...discord,
  };
  const sync = new TaigaSyncService(db as never, taiga as never, settings as never, port, silent);
  return { sync, db, update, port };
}

const moved = {
  action: "change" as const,
  type: "userstory",
  data: { id: 77, status: { name: "Planned" } },
};

describe("a board change Discord cannot be told about", () => {
  it("retags the post and announces the move when the bot is up", async () => {
    const { sync, update, port } = syncWith({});

    expect(await sync.handleWebhook(moved, "fingerprint-1")).toBe(true);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ where: { id: "card-1" }, data: { statusName: "Planned" } });
    expect(port.applyPostState).toHaveBeenCalledWith(
      { channelId: "bug-forum", threadId: "thread-1", taigaRef: 12 },
      expect.objectContaining({ archived: false }),
    );
    expect(port.notify).toHaveBeenCalledWith("notify", expect.objectContaining({ type: "cardMoved", from: "Suggested", to: "Planned" }));
  });

  it("keeps the old column, so the reconcile sweep moves the post once the bot is back", async () => {
    const { sync, update, port } = syncWith({
      applyPostState: vi.fn().mockRejectedValue(new LinkUnavailableError("Discord is not connected")),
    });

    await expect(sync.handleWebhook(moved, "fingerprint-2")).rejects.toThrow(LinkUnavailableError);

    expect(update).toHaveBeenLastCalledWith({ where: { id: "card-1" }, data: { statusName: "Suggested" } });
    expect(port.notify).not.toHaveBeenCalled();
  });

  it("does not mark a deleted card declined until its post says so", async () => {
    const { sync, update } = syncWith({
      applyPostState: vi.fn().mockRejectedValue(new LinkUnavailableError("Discord is not connected")),
    });

    await expect(sync.handleWebhook({ ...moved, action: "delete" }, "fingerprint-3")).rejects.toThrow(LinkUnavailableError);

    expect(update).toHaveBeenLastCalledWith({ where: { id: "card-1" }, data: { declinedAt: null } });
  });

  it("does not undo a card for Discord's own failures, which the bot already logged", async () => {
    const { sync, update } = syncWith({ applyPostState: vi.fn().mockRejectedValue(new Error("Missing Permissions")) });

    await sync.handleWebhook(moved, "fingerprint-4");

    expect(update).toHaveBeenCalledTimes(1);
  });
});

// ------------------------------------------------- Board cards and their comments

type Row = Record<string, unknown>;

const duplicate = () => new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });

/** Just enough of the two card tables, with their unique keys. */
function memoryDb(seed: Row[] = []) {
  const cards: Row[] = seed.map((row) => ({ ...row }));
  const comments: Row[] = [];
  const deliveries = new Set<string>();
  const find = (where: Row) => cards.find((row) => Object.entries(where).every(([key, value]) => row[key] === value));
  const db = {
    taigaWebhookDelivery: {
      create: async ({ data }: { data: { fingerprint: string } }) => {
        if (deliveries.has(data.fingerprint)) throw duplicate();
        deliveries.add(data.fingerprint);
        return data;
      },
    },
    taigaCard: {
      findUnique: async ({ where }: { where: Row }) => {
        const row = find(where);
        return row ? { ...row } : null;
      },
      findMany: async () => cards.map((row) => ({ ...row })),
      create: async ({ data }: { data: Row }) => {
        if (find({ taigaStoryId: data["taigaStoryId"] }) || find({ threadId: data["threadId"] })) throw duplicate();
        const row = { id: `card-${cards.length + 1}`, declinedAt: null, deleting: false, ...data };
        cards.push(row);
        return { ...row };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => ({ ...Object.assign(find(where)!, data) }),
      delete: async ({ where }: { where: Row }) => cards.splice(cards.indexOf(find(where)!), 1)[0],
    },
    taigaCardComment: {
      findMany: async ({ where }: { where: { taigaStoryId: number } }) => comments.filter((row) => row["taigaStoryId"] === where.taigaStoryId),
      create: async ({ data }: { data: Row }) => {
        if (comments.some((row) => row["taigaCommentId"] === data["taigaCommentId"])) throw duplicate();
        comments.push(data);
        return data;
      },
    },
    taigaEpicState: { deleteMany: async () => ({ count: 0 }) },
  };
  return { db, cards, comments };
}

const comment = (id: string, body = `body ${id}`) => ({ id, body, authorName: "Maksim", createdAt: new Date("2026-07-24T18:00:00Z") });

const boardStory = (id: number, statusName = "Planned", tags = ["bug"]) =>
  ({ id, ref: id + 100, subject: `Card ${id}`, statusId: 1, statusName, tags });

function board({ cards = [] as Row[], settings: overrides = {} } = {}) {
  const memory = memoryDb(cards);
  const settings = {
    get: vi.fn().mockResolvedValue({
      enabled: true, activatedAt: new Date(0), epicsSeededAt: new Date(0),
      notificationChannelId: "notify", bugForumChannelId: "bug-forum", suggestionForumChannelId: "idea-forum",
      ...overrides,
    }),
    markEpicsSeeded: vi.fn(),
  };
  const taiga = {
    storyUrl: (ref: number) => `https://tree.taiga.invalid/us/${ref}`,
    epicUrl: () => "",
    statuses: vi.fn().mockResolvedValue([{ id: 1, name: "Suggested" }]),
    createUserStory: vi.fn().mockResolvedValue(boardStory(77, "Suggested")),
    getUserStory: vi.fn(async (id: number) => ({ ...boardStory(id), description: `Full text ${id}`, ownerName: "Owner" })),
    listUserStories: vi.fn().mockResolvedValue([] as ReturnType<typeof boardStory>[]),
    listUserStoryComments: vi.fn().mockResolvedValue([] as ReturnType<typeof comment>[]),
    listEpics: vi.fn().mockResolvedValue([]),
  };
  let posts = 0;
  let messages = 0;
  const port = {
    readForumPost: vi.fn().mockResolvedValue({ starter: { content: "It is stuck" }, author: { id: "42", name: "wolfik" } }),
    applyPostState: vi.fn().mockResolvedValue(undefined),
    createForumPost: vi.fn(async ({ channelId }: { channelId: string }) => {
      posts += 1;
      return { guildId: "guild", channelId, threadId: `new-thread-${posts}` };
    }),
    postCardComment: vi.fn(async (_card: { threadId: string; taigaRef: number }, _comment: { authorName: string; body: string }): Promise<string | null> => {
      messages += 1;
      return `message-${messages}`;
    }),
    notify: vi.fn().mockResolvedValue(undefined),
  };
  const sync = new TaigaSyncService(memory.db as never, taiga as never, settings as never, port, silent);
  return { sync, taiga, port, ...memory };
}

const webhook = (action: "create" | "change" | "delete", data: Row = {}, change?: Row) => ({
  action,
  type: "userstory",
  by: { full_name: "Maksim" },
  data: { id: 5, ref: 105, subject: "Glass lift", description: "See-through walls", status: { name: "Planned" }, tags: ["suggestion"], ...data },
  ...(change ? { change } : {}),
});

const trackedCard = { ...card, taigaStoryId: 5, statusName: "Planned" };
const unreachable = () => new LinkUnavailableError("Discord is not connected");

describe("a card made on the board", () => {
  it("gets a post in its forum with the column's tags, and its comments", async () => {
    const { sync, taiga, port, cards, comments } = board();
    taiga.listUserStoryComments.mockResolvedValue([comment("a"), comment("b")]);

    await sync.handleWebhook(webhook("create"), "f1");

    expect(port.createForumPost).toHaveBeenCalledWith({
      channelId: "idea-forum", title: "Glass lift", content: "See-through walls", tags: ["Approved", "In progress"],
    });
    expect(cards).toEqual([expect.objectContaining({
      taigaStoryId: 5, taigaRef: 105, kind: "SUGGESTION", statusName: "Planned", threadId: "new-thread-1",
      channelId: "idea-forum", title: "Glass lift", authorDiscordId: null, authorName: "Maksim",
    })]);
    expect(port.notify).toHaveBeenCalledWith("notify", expect.objectContaining({ type: "postCreatedFromCard", storyUrl: "https://tree.taiga.invalid/us/105" }));
    expect(port.postCardComment.mock.calls.map(([, sent]) => sent.body)).toEqual(["body a", "body b"]);
    expect(comments.map((row) => row["discordMessageId"])).toEqual(["message-1", "message-2"]);
    expect(taiga.getUserStory).not.toHaveBeenCalled();
  });

  it("is posted when a change first tags it, reading the story if the payload lacks the text", async () => {
    const { sync, taiga, port, cards } = board();
    taiga.getUserStory.mockResolvedValue({ ...boardStory(5), description: "Read in full", ownerName: "Owner" });

    await sync.handleWebhook(webhook("change", { description: undefined }), "f1");

    expect(port.createForumPost).toHaveBeenCalledWith(expect.objectContaining({ channelId: "bug-forum", content: "Read in full" }));
    expect(cards[0]).toMatchObject({ kind: "BUG", authorName: "Owner" });
  });

  it.each([
    ["no tag", { tags: [] }],
    ["both tags", { tags: ["bug", "suggestion"] }],
    ["the In game column", { status: { name: "In game" } }],
    ["an unknown column", { status: { name: "Backlog" } }],
  ])("is left alone with %s", async (_label, data) => {
    const { sync, port, cards } = board();

    await sync.handleWebhook(webhook("create", data), "f1");

    expect(port.createForumPost).not.toHaveBeenCalled();
    expect(cards).toEqual([]);
  });

  it("is left alone while the integration is off or its forum is unset", async () => {
    for (const settings of [{ enabled: false }, { suggestionForumChannelId: "" }]) {
      const { sync, port } = board({ settings });
      await sync.handleWebhook(webhook("create"), "f1");
      expect(port.createForumPost).not.toHaveBeenCalled();
    }
  });

  it("is not recorded when Discord refuses the post", async () => {
    const { sync, port, cards } = board();
    port.createForumPost.mockResolvedValue(null as never);

    await sync.handleWebhook(webhook("create"), "f1");

    expect(cards).toEqual([]);
    expect(port.notify).not.toHaveBeenCalled();
  });

  it("is posted once when two deliveries arrive together, and the later move still applies", async () => {
    const { sync, port, cards } = board();

    await Promise.all([
      sync.handleWebhook(webhook("create"), "f1"),
      sync.handleWebhook(webhook("change", { status: { name: "Done" } }), "f2"),
    ]);

    expect(port.createForumPost).toHaveBeenCalledTimes(1);
    expect(cards).toEqual([expect.objectContaining({ statusName: "Done" })]);
  });
});

describe("a forum post whose create webhook beats its card row", () => {
  it.each(["webhook", "reconcile"])("is not posted a second time by the %s", async (path) => {
    const { sync, taiga, port, cards } = board();
    let finish!: () => void;
    taiga.createUserStory.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(boardStory(77, "Suggested")); }));
    taiga.listUserStories.mockResolvedValue([boardStory(77, "Suggested")]);

    const fromDiscord = sync.handleThreadCreated({ threadId: "thread-1", parentId: "bug-forum", guildId: "guild", name: "Stuck", createdAt: new Date() });
    await vi.waitFor(() => expect(taiga.createUserStory).toHaveBeenCalled());
    const fromBoard = path === "webhook"
      ? sync.handleWebhook(webhook("create", { id: 77, tags: ["bug"], status: { name: "Suggested" } }), "f1")
      : sync.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 5));
    finish();
    await Promise.all([fromDiscord, fromBoard]);

    expect(port.createForumPost).not.toHaveBeenCalled();
    expect(cards).toEqual([expect.objectContaining({ taigaStoryId: 77, threadId: "thread-1" })]);
  });
});

describe("card comments", () => {
  const commented = () => webhook("change", { status: { name: "Planned" } }, { comment: "new", delete_comment_date: null, edit_comment_date: null });

  it("forwards each one once", async () => {
    const { sync, taiga, port, comments } = board({ cards: [trackedCard] });
    taiga.listUserStoryComments.mockResolvedValue([comment("a")]);
    await sync.handleWebhook(commented(), "f1");

    taiga.listUserStoryComments.mockResolvedValue([comment("a"), comment("b")]);
    await sync.handleWebhook(commented(), "f2");

    expect(port.postCardComment.mock.calls.map(([, sent]) => sent.body)).toEqual(["body a", "body b"]);
    expect(port.postCardComment).toHaveBeenCalledWith({ threadId: "thread-1", taigaRef: 12 }, expect.objectContaining({ authorName: "Maksim" }));
    expect(comments).toHaveLength(2);
    expect(port.createForumPost).not.toHaveBeenCalled();
  });

  it("does not repeat one when two syncs overlap", async () => {
    const { sync, taiga, port } = board({ cards: [trackedCard] });
    taiga.listUserStoryComments.mockResolvedValue([comment("a")]);

    await Promise.all([sync.handleWebhook(commented(), "f1"), sync.handleWebhook(commented(), "f2")]);

    expect(port.postCardComment).toHaveBeenCalledTimes(1);
  });

  it("records nothing while the bot is away, so reconcile sends it later", async () => {
    const { sync, taiga, port, comments } = board({ cards: [trackedCard] });
    taiga.listUserStoryComments.mockResolvedValue([comment("a")]);
    taiga.listUserStories.mockResolvedValue([boardStory(5)]);
    port.postCardComment.mockRejectedValueOnce(unreachable());

    await expect(sync.handleWebhook(commented(), "f1")).rejects.toThrow(LinkUnavailableError);
    expect(comments).toEqual([]);

    await sync.reconcile();
    expect(comments).toEqual([expect.objectContaining({ taigaCommentId: "a", cardId: "card-1", discordMessageId: "message-1" })]);
  });

  it("stops at the first one Discord refuses", async () => {
    const { sync, taiga, port, comments } = board({ cards: [trackedCard] });
    taiga.listUserStoryComments.mockResolvedValue([comment("a"), comment("b")]);
    port.postCardComment.mockResolvedValue(null);

    await sync.handleWebhook(commented(), "f1");

    expect(port.postCardComment).toHaveBeenCalledTimes(1);
    expect(comments).toEqual([]);
  });
});

describe("reconciling with the board", () => {
  it("posts existing tagged cards from their full text, with their comments", async () => {
    const { sync, taiga, port, cards, comments } = board();
    taiga.listUserStories.mockResolvedValue([boardStory(1), boardStory(2, "In game"), boardStory(3, "Planned", [])]);
    taiga.listUserStoryComments.mockResolvedValue([comment("a")]);

    await sync.reconcile();

    expect(taiga.getUserStory.mock.calls).toEqual([[1]]);
    expect(port.createForumPost).toHaveBeenCalledTimes(1);
    expect(port.createForumPost).toHaveBeenCalledWith(expect.objectContaining({ content: "Full text 1" }));
    expect(cards).toEqual([expect.objectContaining({ taigaStoryId: 1, authorName: "Owner" })]);
    expect(comments).toHaveLength(1);
    // Posted this sweep, so its comments are not read a second time.
    expect(taiga.listUserStoryComments).toHaveBeenCalledTimes(1);

    await sync.reconcile();
    expect(port.createForumPost).toHaveBeenCalledTimes(1);
  });

  it("forwards missed comments on tracked cards, past one that cannot be read", async () => {
    const other = { ...trackedCard, id: "card-2", taigaStoryId: 6, threadId: "thread-2" };
    const { sync, taiga, port, comments } = board({ cards: [trackedCard, other] });
    taiga.listUserStories.mockResolvedValue([boardStory(5), boardStory(6)]);
    taiga.listUserStoryComments.mockImplementation(async (id: number) => {
      if (id === 5) throw new Error("Taiga hiccup");
      return [comment("z")];
    });

    await sync.reconcile();

    expect(port.createForumPost).not.toHaveBeenCalled();
    expect(comments).toEqual([expect.objectContaining({ taigaCommentId: "z", cardId: "card-2" })]);
  });

  it("asks for no comments while the board cannot be read", async () => {
    const { sync, taiga } = board({ cards: [trackedCard] });
    taiga.listUserStories.mockRejectedValue(new Error("Taiga is down"));

    await sync.reconcile();

    expect(taiga.listUserStoryComments).not.toHaveBeenCalled();
  });

  it("does not post a declined card or one being deleted again", async () => {
    const { sync, taiga, port } = board({
      cards: [
        { ...trackedCard, declinedAt: new Date() },
        { ...trackedCard, id: "card-2", taigaStoryId: 6, threadId: "thread-2", deleting: true },
      ],
    });
    taiga.listUserStories.mockResolvedValue([boardStory(5), boardStory(6)]);

    await sync.reconcile();

    expect(port.createForumPost).not.toHaveBeenCalled();
    expect(taiga.listUserStoryComments).not.toHaveBeenCalled();
  });

  it("stops posting and forwarding as soon as the bot is away", async () => {
    const { sync, taiga, port, cards } = board({ cards: [trackedCard] });
    taiga.listUserStories.mockResolvedValue([boardStory(5), boardStory(1), boardStory(2)]);
    port.createForumPost.mockRejectedValue(unreachable());

    await sync.reconcile();

    expect(port.createForumPost).toHaveBeenCalledTimes(1);
    expect(taiga.listUserStoryComments).not.toHaveBeenCalled();
    expect(cards).toHaveLength(1);
    expect(taiga.listEpics).toHaveBeenCalled();
  });
});
