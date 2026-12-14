import { ChannelType, DiscordAPIError, type Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { LinkUnavailableError } from "../../src/core/link.js";
import { createLogger } from "../../src/core/logger.js";
import { taigaBotPort } from "../../src/features/taiga/discord/forum-port.js";

const silent = createLogger({ service: "test", level: "silent" });
const comment = { authorName: "Maksim", body: "Fixed.", createdAt: new Date(0) };
const post = { channelId: "forum", title: "Doors", content: "@everyone look", tags: ["New"] };

function portFor(channel: unknown, ready = true) {
  const client = { isReady: () => ready, channels: { fetch: vi.fn().mockResolvedValue(channel) } };
  return taigaBotPort(client as unknown as Client, silent);
}

describe("opening a post for a card", () => {
  it("applies the forum's tags and lets the board's text ping nobody", async () => {
    const create = vi.fn().mockResolvedValue({ id: "thread-9" });
    const forum = { id: "forum", guildId: "guild", type: ChannelType.GuildForum, availableTags: [{ id: "tag-new", name: "New" }], threads: { create } };

    expect(await portFor(forum).createForumPost(post)).toEqual({ guildId: "guild", channelId: "forum", threadId: "thread-9" });
    expect(create).toHaveBeenCalledWith({
      name: "Doors",
      message: { content: "@everyone look", allowedMentions: { parse: [] } },
      appliedTags: ["tag-new"],
    });
  });

  it("answers null for Discord's refusals but not for a bot that is not connected", async () => {
    const forum = { type: ChannelType.GuildForum, availableTags: [], threads: { create: vi.fn().mockRejectedValue(new Error("Missing Permissions")) } };
    expect(await portFor(forum).createForumPost(post)).toBeNull();
    expect(await portFor(null).createForumPost(post)).toBeNull();
    await expect(portFor(forum, false).createForumPost(post)).rejects.toThrow(LinkUnavailableError);
    await expect(portFor(forum, false).postCardComment({ threadId: "t", taigaRef: 1 }, comment)).rejects.toThrow(LinkUnavailableError);
  });
});

describe("posting a card comment", () => {
  function thread(send: () => Promise<{ id: string }>) {
    return { isThread: () => true, archived: true, setArchived: vi.fn().mockResolvedValue(undefined), send: vi.fn(send) };
  }

  it("reopens an archived post and closes it again, even when sending fails", async () => {
    const sent = thread(async () => ({ id: "message-1" }));
    expect(await portFor(sent).postCardComment({ threadId: "t", taigaRef: 1 }, comment)).toBe("message-1");
    expect(sent.setArchived.mock.calls).toEqual([[false], [true]]);

    const failed = thread(async () => { throw new Error("Missing Permissions"); });
    expect(await portFor(failed).postCardComment({ threadId: "t", taigaRef: 1 }, comment)).toBeNull();
    expect(failed.setArchived.mock.calls).toEqual([[false], [true]]);
  });
});

describe("a task list in a post", () => {
  const card = { threadId: "t", taigaRef: 1 };
  const tasks = [{ id: 1, ref: 1, subject: "@everyone", statusName: null, isClosed: false, order: 1 }];
  const discordError = (code: number) => new DiscordAPIError({ code, message: "refused" }, code, 404, "PATCH", "url", { body: undefined, files: undefined });
  const unknownMessage = () => discordError(10008);
  const forbidden = () => discordError(50013);

  function thread({ archived = false } = {}) {
    return {
      isThread: () => true,
      archived,
      setArchived: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue({ id: "new-message" }),
      messages: { edit: vi.fn().mockResolvedValue({}), delete: vi.fn().mockResolvedValue(undefined) },
    };
  }

  it("is sent when there is none, pinging nobody", async () => {
    const post = thread();
    expect(await portFor(post).upsertTasksMessage(card, null, tasks)).toBe("new-message");
    expect(post.send).toHaveBeenCalledWith({ embeds: [expect.anything()], allowedMentions: { parse: [] } });
    expect(post.messages.edit).not.toHaveBeenCalled();
    expect(post.setArchived).not.toHaveBeenCalled();
  });

  it("is edited in place, reopening an archived post", async () => {
    const post = thread({ archived: true });
    expect(await portFor(post).upsertTasksMessage(card, "old", tasks)).toBe("old");
    expect(post.messages.edit).toHaveBeenCalledWith("old", { embeds: [expect.anything()], allowedMentions: { parse: [] } });
    expect(post.send).not.toHaveBeenCalled();
    expect(post.setArchived.mock.calls).toEqual([[false], [true]]);
  });

  it("is sent again only when the old message no longer exists", async () => {
    const gone = thread();
    gone.messages.edit.mockRejectedValue(unknownMessage());
    expect(await portFor(gone).upsertTasksMessage(card, "old", tasks)).toBe("new-message");

    const refused = thread({ archived: true });
    refused.messages.edit.mockRejectedValue(forbidden());
    expect(await portFor(refused).upsertTasksMessage(card, "old", tasks)).toBeNull();
    expect(refused.send).not.toHaveBeenCalled();
    expect(refused.setArchived.mock.calls).toEqual([[false], [true]]);
  });

  it("is deleted, counting an already missing message or post as done", async () => {
    const post = thread({ archived: true });
    expect(await portFor(post).deleteTasksMessage(card, "old")).toBe(true);
    expect(post.messages.delete).toHaveBeenCalledWith("old");
    expect(post.setArchived.mock.calls).toEqual([[false], [true]]);

    post.messages.delete.mockRejectedValue(unknownMessage());
    expect(await portFor(post).deleteTasksMessage(card, "old")).toBe(true);
    expect(await portFor(null).deleteTasksMessage(card, "old")).toBe(true);

    post.messages.delete.mockRejectedValue(forbidden());
    expect(await portFor(post).deleteTasksMessage(card, "old")).toBe(false);
  });

  it("is left for later while the bot is not connected", async () => {
    await expect(portFor(thread(), false).upsertTasksMessage(card, null, tasks)).rejects.toThrow(LinkUnavailableError);
    await expect(portFor(thread(), false).deleteTasksMessage(card, "old")).rejects.toThrow(LinkUnavailableError);
  });
});

describe("adding tags to an existing post", () => {
  const card = { channelId: "forum", threadId: "t", taigaRef: 1 };
  const forum = { type: ChannelType.GuildForum, availableTags: [{ id: "tag-new", name: "New" }, { id: "tag-bug", name: "BUG" }] };
  const post = ({ appliedTags = ["tag-new"], archived = false } = {}) => ({
    type: ChannelType.PublicThread,
    appliedTags,
    archived,
    setArchived: vi.fn().mockResolvedValue(undefined),
    setAppliedTags: vi.fn().mockResolvedValue(undefined),
  });
  const discordError = (code: number) => new DiscordAPIError({ code, message: "refused" }, code, 404, "GET", "url", { body: undefined, files: undefined });

  function port(fetchThread: () => Promise<unknown>, ready = true) {
    const fetch = vi.fn(async (id: string) => (id === "forum" ? forum : fetchThread()));
    return taigaBotPort({ isReady: () => ready, channels: { fetch } } as unknown as Client, silent);
  }

  it("adds a missing tag and keeps the rest", async () => {
    const thread = post();
    expect(await port(async () => thread).addPostTags(card, ["Bug"])).toBe(true);
    expect(thread.setAppliedTags).toHaveBeenCalledWith(["tag-new", "tag-bug"]);
    expect(thread.setArchived).not.toHaveBeenCalled();
  });

  it("leaves a post alone when the tag is there, or the forum has none to give", async () => {
    for (const [applied, name] of [[["tag-bug"], "Bug"], [["tag-new"], "Suggestion"]] as const) {
      const thread = post({ appliedTags: [...applied], archived: true });
      expect(await port(async () => thread).addPostTags(card, [name])).toBe(true);
      expect(thread.setAppliedTags).not.toHaveBeenCalled();
      expect(thread.setArchived).not.toHaveBeenCalled();
    }
  });

  it("reopens an archived post and closes it again, even when the edit fails", async () => {
    const thread = post({ archived: true });
    expect(await port(async () => thread).addPostTags(card, ["Bug"])).toBe(true);
    expect(thread.setArchived.mock.calls).toEqual([[false], [true]]);

    const failed = post({ archived: true });
    failed.setAppliedTags.mockRejectedValue(discordError(50013));
    expect(await port(async () => failed).addPostTags(card, ["Bug"])).toBe(false);
    expect(failed.setArchived.mock.calls).toEqual([[false], [true]]);
  });

  it("gives up on a deleted post but not on a failed read", async () => {
    expect(await port(async () => { throw discordError(10003); }).addPostTags(card, ["Bug"])).toBe(true);
    expect(await port(async () => null).addPostTags(card, ["Bug"])).toBe(true);
    expect(await port(async () => { throw new Error("socket hang up"); }).addPostTags(card, ["Bug"])).toBe(false);
  });

  it("is left for later while the bot is not connected", async () => {
    await expect(port(async () => post(), false).addPostTags(card, ["Bug"])).rejects.toThrow(LinkUnavailableError);
  });
});
