import { describe, expect, it } from "vitest";
import {
  EMPTY_BODY_PLACEHOLDER, EMPTY_CARD_DESCRIPTION_PLACEHOLDER, MAX_BODY_LENGTH, MAX_COMMENT_LENGTH,
  MAX_FORUM_CONTENT_LENGTH, MAX_FORUM_TITLE_LENGTH, MAX_SUBJECT_LENGTH,
  buildForumPostContent, buildForumPostTitle, buildStoryDescription, buildStorySubject, discordThreadUrl,
  formatTaigaComment,
} from "../../src/features/taiga/domain/story.js";

const author = { discordId: "700413620319813684", name: "maksimts" };

describe("card subject", () => {
  it("uses the post title", () => {
    expect(buildStorySubject("Elevator doors close too fast")).toBe("Elevator doors close too fast");
  });

  it("truncates an over-long title", () => {
    const subject = buildStorySubject("x".repeat(MAX_SUBJECT_LENGTH + 50));
    expect(subject).toHaveLength(MAX_SUBJECT_LENGTH);
    expect(subject.endsWith("…")).toBe(true);
  });

  it("falls back for a blank title", () => {
    expect(buildStorySubject("   ")).toBe("Untitled post");
  });
});

describe("card description", () => {
  it("keeps the first message, a link back, and the author", () => {
    const description = buildStoryDescription({
      body: "The doors shut before you can walk in.",
      guildId: "1",
      threadId: "2",
      author,
    });
    expect(description).toContain("The doors shut before you can walk in.");
    expect(description).toContain(discordThreadUrl("1", "2"));
    expect(description).toContain("Created by: @maksimts (Discord ID 700413620319813684)");
  });

  it("says so when the post had no readable text", () => {
    const description = buildStoryDescription({ body: "   ", guildId: "1", threadId: "2", author });
    expect(description).toContain(EMPTY_BODY_PLACEHOLDER);
    expect(description).toContain("Created by: @maksimts");
  });

  it("truncates a very long post but keeps the footer intact", () => {
    const description = buildStoryDescription({ body: "y".repeat(MAX_BODY_LENGTH + 500), guildId: "1", threadId: "2", author });
    expect(description).toContain("…");
    expect(description).toContain(discordThreadUrl("1", "2"));
    expect(description).toContain("Created by: @maksimts (Discord ID 700413620319813684)");
    expect(description.length).toBeLessThan(MAX_BODY_LENGTH + 200);
  });
});

describe("forum post from a card", () => {
  it("uses the trimmed subject as the title", () => {
    expect(buildForumPostTitle("  Add a glass lift ")).toBe("Add a glass lift");
  });

  it("truncates an over-long title to Discord's limit", () => {
    const title = buildForumPostTitle("x".repeat(MAX_FORUM_TITLE_LENGTH + 1));
    expect(title).toHaveLength(MAX_FORUM_TITLE_LENGTH);
    expect(title.endsWith("…")).toBe(true);
    expect(buildForumPostTitle("x".repeat(MAX_FORUM_TITLE_LENGTH))).not.toContain("…");
  });

  it("falls back for a blank title", () => {
    expect(buildForumPostTitle("   ")).toBe("Untitled card");
  });

  it("posts the description alone, with no link", () => {
    expect(buildForumPostContent("  The doors shut too fast.\n")).toBe("The doors shut too fast.");
  });

  it("says so when the card has no description", () => {
    expect(buildForumPostContent("  \n ")).toBe(EMPTY_CARD_DESCRIPTION_PLACEHOLDER);
  });

  it("truncates a long description to one Discord message", () => {
    const content = buildForumPostContent("y".repeat(MAX_FORUM_CONTENT_LENGTH + 500));
    expect(content).toHaveLength(MAX_FORUM_CONTENT_LENGTH);
    expect(content.endsWith("…")).toBe(true);
  });
});

describe("comment text", () => {
  it("trims a short comment and leaves it otherwise alone", () => {
    expect(formatTaigaComment("  Fixed in the next update. ")).toBe("Fixed in the next update.");
  });

  it("truncates a very long comment", () => {
    const comment = formatTaigaComment("z".repeat(MAX_COMMENT_LENGTH + 1));
    expect(comment).toHaveLength(MAX_COMMENT_LENGTH);
    expect(comment.endsWith("…")).toBe(true);
  });
});
