import { describe, expect, it } from "vitest";
import { findImportableStories, reconcileCards } from "../../src/features/taiga/domain/reconcile.js";

const tracked = [
  { taigaStoryId: 1, statusName: "Suggested", declinedAt: null },
  { taigaStoryId: 2, statusName: "Planned", declinedAt: null },
  { taigaStoryId: 3, statusName: "In game", declinedAt: null },
];

describe("reconciling tracked cards against the board", () => {
  it("reports a card that moved while the bot was not listening", () => {
    const actions = reconcileCards(tracked, [
      { id: 1, statusName: "Planned" },
      { id: 2, statusName: "Planned" },
      { id: 3, statusName: "In game" },
    ], { remoteComplete: true });
    expect(actions).toEqual([{ type: "moved", taigaStoryId: 1, from: "Suggested", to: "Planned" }]);
  });

  it("ignores a difference that is only casing or padding", () => {
    const actions = reconcileCards(tracked, [
      { id: 1, statusName: " suggested " },
      { id: 2, statusName: "PLANNED" },
      { id: 3, statusName: "In game" },
    ], { remoteComplete: true });
    expect(actions).toEqual([]);
  });

  it("reports a card that disappeared from the board", () => {
    const actions = reconcileCards(tracked, [
      { id: 1, statusName: "Suggested" },
      { id: 3, statusName: "In game" },
    ], { remoteComplete: true });
    expect(actions).toEqual([{ type: "missing", taigaStoryId: 2, lastStatus: "Planned" }]);
  });

  it("never reports deletions when the board could not be read in full", () => {
    const actions = reconcileCards(tracked, [], { remoteComplete: false });
    expect(actions).toEqual([]);
  });

  it("still applies moves it can see from an incomplete read", () => {
    const actions = reconcileCards(tracked, [{ id: 2, statusName: "Done" }], { remoteComplete: false });
    expect(actions).toEqual([{ type: "moved", taigaStoryId: 2, from: "Planned", to: "Done" }]);
  });

  it("leaves already declined cards alone", () => {
    const actions = reconcileCards(
      [{ taigaStoryId: 9, statusName: "Suggested", declinedAt: new Date() }],
      [],
      { remoteComplete: true },
    );
    expect(actions).toEqual([]);
  });

  it("skips a card whose remote status is unreadable rather than guessing", () => {
    const actions = reconcileCards(
      [{ taigaStoryId: 1, statusName: "Suggested", declinedAt: null }],
      [{ id: 1, statusName: null }],
      { remoteComplete: true },
    );
    expect(actions).toEqual([]);
  });
});

describe("finding board cards to import", () => {
  it("returns untracked tagged cards in active columns, in board order", () => {
    const found = findImportableStories([], [
      { id: 5, statusName: "Done", tags: ["SUGGESTION"] },
      { id: 4, statusName: "Suggested", tags: ["ui", "bug"] },
    ]);
    expect(found).toEqual([
      { id: 5, statusName: "Done", kind: "SUGGESTION" },
      { id: 4, statusName: "Suggested", kind: "BUG" },
    ]);
  });

  it("skips cards that already have a post", () => {
    const remote = [
      { id: 1, statusName: "Planned", tags: ["bug"] },
      { id: 2, statusName: "Planned", tags: ["bug"] },
    ];
    expect(findImportableStories(new Set([1]), remote).map((story) => story.id)).toEqual([2]);
  });

  it("skips shipped, unknown, unreadable and ambiguous cards", () => {
    expect(findImportableStories([], [
      { id: 1, statusName: "In game", tags: ["bug"] },
      { id: 2, statusName: "Backlog", tags: ["bug"] },
      { id: 3, statusName: null, tags: ["bug"] },
      { id: 4, statusName: "Planned", tags: [] },
      { id: 5, statusName: "Planned", tags: ["bug", "suggestion"] },
    ])).toEqual([]);
  });
});
