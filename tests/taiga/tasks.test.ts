import { describe, expect, it } from "vitest";
import {
  MAX_TASK_LIST_LENGTH, MAX_TASK_SUBJECT_LENGTH, formatTaskList, sortTasks, taskStatusIcon, tasksDigest,
  type TaigaTaskView,
} from "../../src/features/taiga/domain/tasks.js";

const task = (id: number, overrides: Partial<TaigaTaskView> = {}): TaigaTaskView =>
  ({ id, ref: id, subject: `Task ${id}`, statusName: "New", isClosed: false, order: id, ...overrides });

describe("task order", () => {
  it("sorts by board order, then ref, then id, without touching the input", () => {
    const tasks = [task(4, { order: 2 }), task(3, { order: 1, ref: 9 }), task(2, { order: 1, ref: 5 }), task(1, { order: 1, ref: 5 })];
    expect(sortTasks(tasks).map(({ id }) => id)).toEqual([1, 2, 3, 4]);
    expect(tasks[0]!.id).toBe(4);
  });
});

describe("task digest", () => {
  it("is the same whatever order the tasks arrive in", () => {
    expect(tasksDigest([task(1), task(2)])).toBe(tasksDigest([task(2), task(1)]));
    expect(tasksDigest([task(1)])).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes with anything the list shows", () => {
    const before = tasksDigest([task(1), task(2)]);
    for (const change of [{ subject: "Other" }, { statusName: "Done" }, { isClosed: true }, { order: 9 }]) {
      expect(tasksDigest([task(1, change), task(2)])).not.toBe(before);
    }
    expect(tasksDigest([task(1)])).not.toBe(before);
  });
});

describe("task icons", () => {
  it("ticks closed tasks and marks active ones", () => {
    expect(taskStatusIcon({ isClosed: true, statusName: "In progress" })).toBe("✅");
    for (const statusName of [" In Progress ", "Ready for test", "In review"]) {
      expect(taskStatusIcon({ isClosed: false, statusName })).toBe("🔄");
    }
    for (const statusName of ["New", "Needs info", null]) {
      expect(taskStatusIcon({ isClosed: false, statusName })).toBe("⬜");
    }
  });
});

describe("task list", () => {
  it("shows progress and one line per task in order", () => {
    expect(formatTaskList([task(2, { statusName: null }), task(1, { isClosed: true, statusName: "Closed" })])).toEqual({
      title: "Tasks (1/2)", description: "✅ Task 1 *(Closed)*\n⬜ Task 2", allDone: false,
    });
  });

  it("is all done only when there are tasks and every one is closed", () => {
    expect(formatTaskList([task(1, { isClosed: true })]).allDone).toBe(true);
    expect(formatTaskList([]).allDone).toBe(false);
  });

  it("shortens one very long subject", () => {
    const { description } = formatTaskList([task(1, { subject: "x".repeat(500), statusName: null })]);
    expect(description).toBe(`⬜ ${"x".repeat(MAX_TASK_SUBJECT_LENGTH - 1)}…`);
  });

  it("counts what does not fit and keeps the total in the header", () => {
    const tasks = Array.from({ length: 100 }, (_, index) => task(index + 1, { subject: "y".repeat(100) }));
    const { title, description } = formatTaskList(tasks);
    const lines = description.split("\n");
    expect(title).toBe("Tasks (0/100)");
    expect(description.length).toBeLessThanOrEqual(MAX_TASK_LIST_LENGTH);
    expect(lines.at(-1)).toBe(`…and ${100 - (lines.length - 1)} more`);
  });
});
