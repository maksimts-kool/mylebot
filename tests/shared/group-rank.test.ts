import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupRankService } from "../../src/shared/group-rank.js";

const log = { warn: vi.fn() } as never;
const answer = (body: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 503, json: async () => body }));
const ranks = () => new GroupRankService({ ROBLOX_GROUP_ID: 200n } as never, log);

/** Former staff are deleted on this answer, so "not a member" must never stand in for "no answer". */
describe("group rank lookup", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("reads a member's rank", async () => {
    answer({ data: [{ group: { id: 200 }, role: { name: "Engineer", rank: 7 } }] });
    await expect(ranks().rankNumber(1n)).resolves.toBe(7);
    await expect(ranks().forUser(1n)).resolves.toEqual({ rankNumber: 7, rankName: "Engineer" });
  });

  it("gives rank 0 to somebody Roblox lists without the group", async () => {
    answer({ data: [{ group: { id: 999 }, role: { name: "Fan", rank: 1 } }] });
    await expect(ranks().rankNumber(1n)).resolves.toBe(0);
    await expect(ranks().forUser(1n)).resolves.toBeNull();
  });

  it("says it does not know when Roblox fails or answers something else", async () => {
    answer({}, false);
    await expect(ranks().rankNumber(1n)).resolves.toBeNull();
    answer({ errors: [] });
    await expect(ranks().rankNumber(1n)).resolves.toBeNull();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timeout")));
    await expect(ranks().rankNumber(1n)).resolves.toBeNull();
  });
});
