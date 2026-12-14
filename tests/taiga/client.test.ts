import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/core/config.js";
import { TaigaApiError, TaigaClient } from "../../src/features/taiga/client.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://example.invalid/db",
  ROBLOX_INGESTION_SECRET: "12345678901234567890123456789012",
  ROBLOX_UNIVERSE_ID: "100",
  ROBLOX_GROUP_ID: "200",
  ROBLOX_ALLOWED_PLACE_IDS: "300",
  TAIGA_BASE_URL: "https://api.taiga.invalid",
  TAIGA_WEB_URL: "https://tree.taiga.invalid",
  TAIGA_USERNAME: "bot",
  TAIGA_PASSWORD: "super-secret-password",
  TAIGA_PROJECT_SLUG: "my-lifts",
});

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
let handlers: Record<string, Handler>;
let calls: Array<{ url: string; token: string | null }>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  calls = [];
  handlers = {};
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const headers = new Headers(init.headers);
    const authorization = headers.get("Authorization");
    calls.push({ url, token: authorization ? authorization.replace("Bearer ", "") : null });
    const key = Object.keys(handlers).find((path) => url.includes(path));
    if (!key) throw new Error(`Unexpected request: ${url}`);
    return handlers[key]!(url, init);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Taiga authentication", () => {
  it("logs in once and reuses the token across requests", async () => {
    let logins = 0;
    handlers["/auth"] = () => { logins += 1; return json({ auth_token: "token-1", refresh: "refresh-1" }); };
    handlers["/projects/by_slug"] = () => json({ id: 42 });
    handlers["/userstory-statuses"] = () => json([{ id: 1, name: "Suggested" }]);

    const client = new TaigaClient(config);
    await client.statuses();
    await client.projectId();

    expect(logins).toBe(1);
    expect(calls.filter((call) => call.url.includes("/projects/by_slug"))).toHaveLength(1);
    expect(calls.find((call) => call.url.includes("/userstory-statuses"))?.token).toBe("token-1");
  });

  it("refreshes and retries once when the token has expired", async () => {
    handlers["/auth/refresh"] = () => json({ auth_token: "token-2", refresh: "refresh-2" });
    handlers["/auth"] = () => json({ auth_token: "token-1", refresh: "refresh-1" });
    let projectCalls = 0;
    handlers["/projects/by_slug"] = () => {
      projectCalls += 1;
      return projectCalls === 1 ? json({ error: "expired" }, 401) : json({ id: 42 });
    };

    const client = new TaigaClient(config);
    expect(await client.projectId()).toBe(42);
    expect(projectCalls).toBe(2);
    const projectRequests = calls.filter((call) => call.url.includes("/projects/by_slug"));
    expect(projectRequests.map((call) => call.token)).toEqual(["token-1", "token-2"]);
  });

  it("falls back to a full login when the refresh token is dead too", async () => {
    handlers["/auth/refresh"] = () => json({ error: "invalid" }, 401);
    let logins = 0;
    handlers["/auth"] = () => { logins += 1; return json({ auth_token: `token-${logins}`, refresh: "refresh" }); };
    let statusCalls = 0;
    handlers["/userstory-statuses"] = () => {
      statusCalls += 1;
      return statusCalls === 1 ? json({ error: "expired" }, 401) : json([{ id: 1, name: "Suggested" }]);
    };
    handlers["/projects/by_slug"] = () => json({ id: 42 });

    const client = new TaigaClient(config);
    expect(await client.statuses()).toEqual([{ id: 1, name: "Suggested" }]);
    expect(logins).toBe(2);
  });

  it("collapses concurrent callers onto a single login", async () => {
    let logins = 0;
    handlers["/auth"] = async () => {
      logins += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return json({ auth_token: "token-1", refresh: "refresh-1" });
    };
    handlers["/projects/by_slug"] = () => json({ id: 42 });

    const client = new TaigaClient(config);
    await Promise.all([client.projectId(), client.projectId(), client.projectId()]);
    expect(logins).toBe(1);
  });
});

describe("Taiga requests", () => {
  beforeEach(() => {
    handlers["/auth"] = () => json({ auth_token: "token-1", refresh: "refresh-1" });
    handlers["/projects/by_slug"] = () => json({ id: 42 });
  });

  it("creates a user story in the requested column with its tags", async () => {
    let body: Record<string, unknown> = {};
    handlers["/userstories"] = (_url, init) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return json({ id: 555, ref: 12, subject: "Doors", status: 1, status_extra_info: { name: "Suggested" }, tags: [["bug", "#fff"]] });
    };

    const client = new TaigaClient(config);
    const story = await client.createUserStory({ subject: "Doors", description: "text", statusId: 1, tags: ["bug"] });

    expect(body).toMatchObject({ project: 42, subject: "Doors", description: "text", status: 1, tags: ["bug"] });
    expect(story).toMatchObject({ id: 555, ref: 12, statusName: "Suggested", tags: ["bug"] });
  });

  it("asks for the whole board rather than one page", async () => {
    let paginationHeader: string | null = null;
    handlers["/userstories?project"] = (_url, init) => {
      paginationHeader = new Headers(init.headers).get("x-disable-pagination");
      return json([{ id: 1, ref: 2, subject: "a", status: 3, status_extra_info: { name: "Planned" }, tags: [] }]);
    };

    const client = new TaigaClient(config);
    const stories = await client.listUserStories();
    expect(paginationHeader).toBe("True");
    expect(stories).toEqual([{ id: 1, ref: 2, subject: "a", statusId: 3, statusName: "Planned", tags: [] }]);
  });

  it("reports a failure without ever echoing the credentials", async () => {
    handlers["/userstories"] = () => json({ detail: "permission denied" }, 403);
    const client = new TaigaClient(config);
    const error = await client.createUserStory({ subject: "x", description: "y" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TaigaApiError);
    expect((error as TaigaApiError).status).toBe(403);
    expect(String(error)).not.toContain(config.TAIGA_PASSWORD);
    expect(String(error)).not.toContain(config.TAIGA_USERNAME);
  });

  it("builds board links from the web URL, not the API URL", () => {
    const client = new TaigaClient(config);
    expect(client.storyUrl(12)).toBe("https://tree.taiga.invalid/project/my-lifts/us/12");
    expect(client.epicUrl(3)).toBe("https://tree.taiga.invalid/project/my-lifts/epic/3");
  });
});

describe("Taiga story details and comments", () => {
  beforeEach(() => {
    handlers["/auth"] = () => json({ auth_token: "token-1", refresh: "refresh-1" });
  });

  it("reads a story with its description and owner", async () => {
    handlers["/userstories/555"] = () => json({
      id: 555, ref: 12, subject: "Doors", status: 1, status_extra_info: { name: "Planned" }, tags: [["bug", null]],
      description: "They shut too fast.", owner_extra_info: { full_name_display: "Maksim", username: "maksimts" },
    });

    expect(await new TaigaClient(config).getUserStory(555)).toEqual({
      id: 555, ref: 12, subject: "Doors", statusId: 1, statusName: "Planned", tags: ["bug"],
      description: "They shut too fast.", ownerName: "Maksim",
    });
  });

  it("defaults a missing description and owner", async () => {
    handlers["/userstories/1"] = () => json({ id: 1, description: null, owner_extra_info: null });
    expect(await new TaigaClient(config).getUserStory(1)).toMatchObject({ description: "", ownerName: null });

    handlers["/userstories/2"] = () => json({ id: 2, owner_extra_info: { username: "maksimts" } });
    expect(await new TaigaClient(config).getUserStory(2)).toMatchObject({ ownerName: "maksimts" });
  });

  it("lists every visible comment oldest first", async () => {
    let paginationHeader: string | null = null;
    handlers["/history/userstory/555?type=comment"] = (_url, init) => {
      paginationHeader = new Headers(init.headers).get("x-disable-pagination");
      return json([
        { id: "c", comment: "third", created_at: "2026-07-24T20:00:00Z", user: { username: "maksimts" } },
        { id: "b", comment: " second ", created_at: "2026-07-24T19:00:00Z", user: { name: "Maksim", username: "maksimts" } },
        { id: "a", comment: "first", created_at: "not a date", user: null },
        { id: "gone", comment: "deleted", delete_comment_date: "2026-07-24T21:00:00Z" },
        { id: "hidden", comment: "hidden", is_hidden: true },
        { id: "blank", comment: "  " },
        { comment: "no id" },
        { id: 9, comment: "numeric id" },
      ]);
    };

    expect(await new TaigaClient(config).listUserStoryComments(555)).toEqual([
      { id: "a", body: "first", authorName: "Taiga", createdAt: new Date(0) },
      { id: "b", body: "second", authorName: "Maksim", createdAt: new Date("2026-07-24T19:00:00Z") },
      { id: "c", body: "third", authorName: "maksimts", createdAt: new Date("2026-07-24T20:00:00Z") },
    ]);
    expect(paginationHeader).toBe("True");
  });
});

describe("Taiga tasks", () => {
  beforeEach(() => {
    handlers["/auth"] = () => json({ auth_token: "token-1", refresh: "refresh-1" });
    handlers["/projects/by_slug"] = () => json({ id: 42 });
  });

  it("lists a story's tasks in board order", async () => {
    let paginationHeader: string | null = null;
    handlers["/tasks?user_story=555"] = (_url, init) => {
      paginationHeader = new Headers(init.headers).get("x-disable-pagination");
      return json([
        { id: 2, ref: 11, subject: "Second", us_order: 20, user_story: 555, status_extra_info: { name: "Closed", is_closed: true } },
        { id: 3, user_story: { id: 555 }, status_extra_info: null, is_closed: true },
        { id: 1, ref: 10, subject: "First", us_order: 10, user_story: 555, status_extra_info: { name: "New", is_closed: false } },
      ]);
    };

    expect(await new TaigaClient(config).listUserStoryTasks(555)).toEqual([
      { id: 1, ref: 10, subject: "First", statusName: "New", isClosed: false, order: 10, userStoryId: 555 },
      { id: 2, ref: 11, subject: "Second", statusName: "Closed", isClosed: true, order: 20, userStoryId: 555 },
      { id: 3, ref: 0, subject: "", statusName: null, isClosed: true, order: Number.MAX_SAFE_INTEGER, userStoryId: 555 },
    ]);
    expect(paginationHeader).toBe("True");
  });

  it("lists the whole project's tasks, including those outside a story", async () => {
    handlers["/tasks?project=42"] = () => json([{ id: 1, user_story: null }]);
    expect(await new TaigaClient(config).listProjectTasks()).toEqual([expect.objectContaining({ id: 1, userStoryId: null })]);
  });
});
