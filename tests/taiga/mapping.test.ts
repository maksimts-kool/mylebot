import { describe, expect, it } from "vitest";
import {
  DECLINED_TAGS, ForumCategoryTag, ForumTag, INITIAL_COLUMN, KNOWN_COLUMNS, KNOWN_FORUM_TAGS, TaigaColumn, TaigaTag,
  categoryForumTagForKind, isKnownColumn, isShippedColumn, kindForTaigaTags, normalizeTaigaTags, shouldArchiveForColumn,
  shouldImportFromColumn, tagsForColumn, taigaTagForKind,
} from "../../src/features/taiga/domain/mapping.js";

describe("column to forum tag mapping", () => {
  it("tags a suggested card as New only", () => {
    expect(tagsForColumn(TaigaColumn.SUGGESTED)).toEqual([ForumTag.NEW]);
  });

  it("tags planned and in-progress cards as Approved plus In progress", () => {
    expect(tagsForColumn(TaigaColumn.PLANNED)).toEqual([ForumTag.APPROVED, ForumTag.IN_PROGRESS]);
    expect(tagsForColumn(TaigaColumn.IN_PROGRESS)).toEqual([ForumTag.APPROVED, ForumTag.IN_PROGRESS]);
  });

  it("leaves only Approved once a card is done or in game", () => {
    expect(tagsForColumn(TaigaColumn.DONE)).toEqual([ForumTag.APPROVED]);
    expect(tagsForColumn(TaigaColumn.IN_GAME)).toEqual([ForumTag.APPROVED]);
  });

  it("declines with the Declined tag alone", () => {
    expect(DECLINED_TAGS).toEqual([ForumTag.DECLINED]);
  });

  it("matches column names regardless of case and padding", () => {
    expect(tagsForColumn("  in PROGRESS ")).toEqual([ForumTag.APPROVED, ForumTag.IN_PROGRESS]);
    expect(isKnownColumn("in game")).toBe(true);
  });

  it("refuses to guess for a column it does not know", () => {
    expect(tagsForColumn("Backlog")).toBeNull();
    expect(isKnownColumn("Backlog")).toBe(false);
  });

  it("starts new posts in the suggested column", () => {
    expect(INITIAL_COLUMN).toBe(TaigaColumn.SUGGESTED);
    expect(KNOWN_COLUMNS).toContain(INITIAL_COLUMN);
  });
});

describe("terminal states", () => {
  it("treats only In game as shipped", () => {
    expect(isShippedColumn(TaigaColumn.IN_GAME)).toBe(true);
    expect(isShippedColumn(TaigaColumn.DONE)).toBe(false);
    expect(isShippedColumn(TaigaColumn.SUGGESTED)).toBe(false);
  });

  it("archives shipped posts but leaves work-in-progress posts open", () => {
    expect(shouldArchiveForColumn(TaigaColumn.IN_GAME)).toBe(true);
    expect(shouldArchiveForColumn(TaigaColumn.DONE)).toBe(false);
    expect(shouldArchiveForColumn(TaigaColumn.PLANNED)).toBe(false);
  });
});

describe("Taiga card tags", () => {
  it("reads plain names and [name, colour] pairs, dropping anything else", () => {
    expect(normalizeTaigaTags([" bug ", ["suggestion", "#fff"], ["ui", null], "  ", ["", "#000"], 7, null, []]))
      .toEqual(["bug", "suggestion", "ui"]);
  });

  it("treats a missing tag list as empty", () => {
    expect(normalizeTaigaTags(undefined)).toEqual([]);
    expect(normalizeTaigaTags(null)).toEqual([]);
    expect(normalizeTaigaTags("bug")).toEqual([]);
  });

  it("names the Taiga tag for each kind", () => {
    expect(taigaTagForKind("BUG")).toBe(TaigaTag.BUG);
    expect(taigaTagForKind("SUGGESTION")).toBe(TaigaTag.SUGGESTION);
  });

  it("picks a kind regardless of case, padding and unrelated tags", () => {
    expect(kindForTaigaTags(["ui", " BUG "])).toBe("BUG");
    expect(kindForTaigaTags(["Suggestion"])).toBe("SUGGESTION");
  });

  it("refuses to guess with neither or both tags", () => {
    expect(kindForTaigaTags([])).toBeNull();
    expect(kindForTaigaTags(["ui", "bugfix"])).toBeNull();
    expect(kindForTaigaTags(["bug", "suggestion"])).toBeNull();
  });
});

describe("importable columns", () => {
  it("imports from every active column", () => {
    for (const column of [TaigaColumn.SUGGESTED, TaigaColumn.PLANNED, TaigaColumn.IN_PROGRESS, TaigaColumn.DONE, " done "]) {
      expect(shouldImportFromColumn(column)).toBe(true);
    }
  });

  it("skips shipped, unknown and missing columns", () => {
    for (const column of [TaigaColumn.IN_GAME, "in GAME", "Backlog", "", null, undefined]) {
      expect(shouldImportFromColumn(column)).toBe(false);
    }
  });
});

describe("forum category tags", () => {
  it("names the category for each kind", () => {
    expect(categoryForumTagForKind("BUG")).toBe("Bug");
    expect(categoryForumTagForKind("SUGGESTION")).toBe("Suggestion");
  });

  it("stays out of the tags a column change replaces", () => {
    for (const category of Object.values(ForumCategoryTag)) expect(KNOWN_FORUM_TAGS).not.toContain(category);
  });
});
