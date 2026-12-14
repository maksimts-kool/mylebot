import { ChannelType, Events, type Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../../src/core/logger.js";
import { registerForumListener } from "../../src/features/taiga/discord/forum-listener.js";

function listen() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const client = { user: { id: "bot" }, on: (event: string, handler: (...args: unknown[]) => void) => handlers.set(event, handler) };
  const taiga = { threadCreated: vi.fn().mockResolvedValue(undefined), threadDeleted: vi.fn().mockResolvedValue(undefined) };
  registerForumListener(client as unknown as Client, taiga, createLogger({ service: "test", level: "silent" }));
  const create = (ownerId: string | null) => handlers.get(Events.ThreadCreate)!({
    id: "thread-1", ownerId, parentId: "forum", parent: { type: ChannelType.GuildForum }, guildId: "guild", name: "Doors", createdAt: null,
  }, true);
  return { taiga, create };
}

describe("the forum listener", () => {
  it("passes on a member's post", () => {
    const { taiga, create } = listen();
    create("member");
    expect(taiga.threadCreated).toHaveBeenCalledWith({ threadId: "thread-1", parentId: "forum", guildId: "guild", name: "Doors", createdAt: null });
  });

  it("ignores a post the bot opened itself", () => {
    const { taiga, create } = listen();
    create("bot");
    expect(taiga.threadCreated).not.toHaveBeenCalled();
  });
});
