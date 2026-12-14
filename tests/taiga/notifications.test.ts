import { describe, expect, it } from "vitest";
import { authorValue, renderCommentEmbed, renderNotice, renderTasksEmbed } from "../../src/features/taiga/discord/notifications.js";
import type { CardView, TaigaNotice } from "../../src/features/taiga/link.js";

const card: CardView = {
  kind: "BUG", title: "Doors", statusName: "Planned", authorDiscordId: null, authorName: "Maksim",
  guildId: "1", channelId: "2", threadId: "3", taigaRef: 12,
};
const storyUrl = "https://tree.taiga.invalid/us/12";
const fields = (notice: TaigaNotice) => renderNotice(notice).embed.toJSON().fields ?? [];

describe("naming a card's author", () => {
  it("mentions a Discord author and names a board author", () => {
    expect(authorValue({ ...card, authorDiscordId: "42" })).toBe("<@42>");
    expect(authorValue(card)).toBe("Maksim");
    expect(authorValue({ ...card, authorName: "" })).toBe("Taiga");
  });

  it("never renders a null mention in any notice", () => {
    const notices: TaigaNotice[] = [
      { type: "cardCreated", card, storyUrl },
      { type: "postCreatedFromCard", card, storyUrl },
      { type: "cardMoved", card, from: "Suggested", to: "Planned", storyUrl },
      { type: "cardDeclined", card },
      { type: "postRemoved", card },
    ];
    for (const notice of notices) {
      expect(fields(notice)).toContainEqual({ name: "Author", value: "Maksim", inline: true });
    }
  });
});

describe("a post made from a card", () => {
  it("is announced with its kind, column and links", () => {
    const { embed, buttons } = renderNotice({ type: "postCreatedFromCard", card, storyUrl });
    expect(embed.toJSON()).toMatchObject({ title: "🆕 Bug report posted from Taiga", description: "**Doors**" });
    expect(embed.toJSON().fields).toContainEqual({ name: "Column", value: "Planned", inline: true });
    expect(buttons.map((button) => (button.toJSON() as { url?: string }).url)).toEqual(["https://discord.com/channels/1/3", storyUrl]);
  });
});

describe("a forwarded comment", () => {
  it("shows the commenter, the text and the time, with no link", () => {
    const createdAt = new Date("2026-07-24T18:00:00Z");
    expect(renderCommentEmbed({ authorName: "Maksim", body: "  Fixed. ", createdAt }).toJSON()).toEqual({
      author: { name: "Maksim" }, description: "Fixed.", color: 0x3b82f6, timestamp: createdAt.toISOString(),
    });
  });
});

describe("a card's task list", () => {
  const task = { id: 1, ref: 1, subject: "Wire it", statusName: "New", isClosed: false, order: 1 };

  it("is blue with its progress while work remains, and links nowhere", () => {
    expect(renderTasksEmbed([task]).toJSON()).toEqual({ title: "Tasks (0/1)", description: "⬜ Wire it *(New)*", color: 0x3b82f6 });
  });

  it("turns green when every task is done", () => {
    expect(renderTasksEmbed([{ ...task, isClosed: true }]).toJSON()).toMatchObject({ title: "Tasks (1/1)", color: 0x22c55e });
  });
});
