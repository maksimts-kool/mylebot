import { ChannelType, type Client } from "discord.js";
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
