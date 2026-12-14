/** A card's tasks as its forum post lists them. Pure. */
import { createHash } from "node:crypto";

export type TaigaTaskView = {
  id: number;
  ref: number;
  subject: string;
  statusName: string | null;
  isClosed: boolean;
  order: number;
};

/** Discord allows 4,096 characters in an embed description; this leaves headroom. */
export const MAX_TASK_LIST_LENGTH = 4_000;
export const MAX_TASK_SUBJECT_LENGTH = 200;

const ACTIVE_STATUS_WORDS = ["progress", "test", "review"];

export function sortTasks<T extends Pick<TaigaTaskView, "order" | "ref" | "id">>(tasks: T[]): T[] {
  return [...tasks].sort((a, b) => a.order - b.order || a.ref - b.ref || a.id - b.id);
}

/** Changes exactly when the message would, so an unchanged list is never re-edited. */
export function tasksDigest(tasks: TaigaTaskView[]): string {
  const shown = sortTasks(tasks).map(({ id, subject, statusName, isClosed, order }) => [id, subject, statusName, isClosed, order]);
  return createHash("sha256").update(JSON.stringify(shown), "utf8").digest("hex");
}

export function taskStatusIcon({ isClosed, statusName }: Pick<TaigaTaskView, "isClosed" | "statusName">): string {
  if (isClosed) return "✅";
  const status = statusName?.trim().toLowerCase() ?? "";
  return ACTIVE_STATUS_WORDS.some((word) => status.includes(word)) ? "🔄" : "⬜";
}

function taskLine(task: TaigaTaskView): string {
  const trimmed = task.subject.trim();
  const subject = trimmed.length <= MAX_TASK_SUBJECT_LENGTH
    ? trimmed
    : `${trimmed.slice(0, MAX_TASK_SUBJECT_LENGTH - 1).trimEnd()}…`;
  const status = task.statusName ? ` *(${task.statusName})*` : "";
  return `${taskStatusIcon(task)} ${subject}${status}`;
}

const moreLine = (count: number) => `…and ${count} more`;

/** The progress header and one line per task, cut off with a count when too long. */
export function formatTaskList(tasks: TaigaTaskView[]): { title: string; description: string; allDone: boolean } {
  const done = tasks.filter((task) => task.isClosed).length;
  const lines = sortTasks(tasks).map(taskLine);
  let description = lines.join("\n");
  if (description.length > MAX_TASK_LIST_LENGTH) {
    // Room is kept for the longest possible "more" line.
    const budget = MAX_TASK_LIST_LENGTH - moreLine(lines.length).length;
    const kept: string[] = [];
    let used = 0;
    for (const line of lines) {
      if (used + line.length + 1 > budget) break;
      kept.push(line);
      used += line.length + 1;
    }
    description = [...kept, moreLine(lines.length - kept.length)].join("\n");
  }
  return { title: `Tasks (${done}/${tasks.length})`, description, allDone: tasks.length > 0 && done === tasks.length };
}
