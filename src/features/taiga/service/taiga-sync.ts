import { Prisma, type TaigaCard, type TaigaCardKind } from "@prisma/client";
import type { Db } from "../../../core/db.js";
import { errorType } from "../../../core/errors.js";
import { LinkUnavailableError } from "../../../core/link.js";
import type { Logger } from "../../../core/logger.js";
import { TaigaApiError, type TaigaClient, type TaigaEpic, type TaigaStory, type TaigaTask } from "../client.js";
import {
  DECLINED_TAGS, INITIAL_COLUMN, KNOWN_COLUMNS, TaigaTag, isKnownColumn, isShippedColumn,
  categoryForumTagForKind, kindForTaigaTags, sameName, shouldArchiveForColumn, shouldImportFromColumn, tagsForColumn,
  taigaTagForKind,
} from "../domain/mapping.js";
import { findImportableStories, reconcileCards } from "../domain/reconcile.js";
import { buildForumPostContent, buildForumPostTitle, buildStoryDescription, buildStorySubject } from "../domain/story.js";
import { tasksDigest, type TaigaTaskView } from "../domain/tasks.js";
import {
  currentColumn, hasNewComment, storyTags, taskStoryId, webhookActorName, type TaigaWebhookPayload,
} from "../domain/webhook.js";
import type { ForumPostMeta, TaigaBotPort, TaigaNotice } from "../link.js";
import type { TaigaSettings, TaigaSettingsService } from "./settings.js";

/** The board's side of the configuration health check. The forums are checked where Discord is. */
export type HealthReport = {
  enabled: boolean;
  trackedCards: number;
  missingColumns: string[];
  problems: string[];
};

/** What is known about a board card that has no forum post yet. */
type StoryCandidate = {
  ref: number;
  subject: string;
  statusName: string | null;
  tags: string[];
  /** Undefined when the source did not carry it, so the story is read in full. */
  description?: string | undefined;
  ownerName?: string | null;
};

/**
 * Two-way sync between the forums and the board. Taiga, the card rows and
 * every decision are here; Discord is reached through the bot half, which
 * reads posts, retags them and posts the notifications.
 *
 * When the bot cannot be reached, a board change is not recorded as applied:
 * the row keeps its old state, so the reconcile sweep that runs once the
 * gateway is back sees the difference and repairs the post.
 */
export class TaigaSyncService {
  private readonly log: Logger;
  /** Cards being made from forum posts whose row is not committed yet. */
  private readonly pendingDiscordCreates = new Set<Promise<void>>();
  private readonly importingStories = new Map<number, Promise<TaigaCard | null>>();
  private readonly syncingComments = new Map<number, Promise<void>>();
  private readonly syncingTasks = new Map<number, Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly taiga: TaigaClient,
    private readonly settings: TaigaSettingsService,
    private readonly discord: TaigaBotPort,
    log: Logger,
  ) {
    this.log = log.child({ category: "taiga" });
  }

  /** Narrates a change in the notifications channel. Never throws into the sync path. */
  private async notify(notice: TaigaNotice): Promise<void> {
    try {
      const { notificationChannelId } = await this.settings.get();
      if (!notificationChannelId) return;
      await this.discord.notify(notificationChannelId, notice);
    } catch (error) {
      if (error instanceof LinkUnavailableError) {
        this.log.debug({ notice: notice.type, reason: error.message }, "Discord is not reachable; a board notification was skipped");
        return;
      }
      this.log.warn({ err: error, errorType: errorType(error) }, "Could not post to the notifications channel");
    }
  }

  // ---------------------------------------------------------------- Discord → Taiga

  /**
   * A new forum post becomes a card in the first column. Posts that predate the
   * integration being switched on are ignored, so enabling it never back-fills
   * the existing forums.
   */
  async handleThreadCreated(post: ForumPostMeta): Promise<void> {
    const settings = await this.settings.get();
    if (!settings.enabled || !settings.activatedAt) return;
    const kind = this.kindForChannel(post.parentId, settings.bugForumChannelId, settings.suggestionForumChannelId);
    if (!kind) return;
    const createdAt = post.createdAt ?? new Date();
    if (createdAt < settings.activatedAt) return;

    const existing = await this.db.taigaCard.findUnique({ where: { threadId: post.threadId } });
    if (existing) return;

    // Only now is the post worth reading: it is in a tracked forum and new.
    const { starter, author } = await this.discord.readForumPost(post.threadId);
    if (!author) {
      this.log.warn({ threadId: post.threadId }, "Forum post has no resolvable author; skipping card creation");
      return;
    }
    if (starter && !starter.content) {
      // Empty content on a real message means the privileged MessageContent
      // intent is missing or the post genuinely had only attachments.
      this.log.warn({ threadId: post.threadId }, "Forum post starter message had no readable content");
    }

    const statusId = await this.statusIdFor(INITIAL_COLUMN);
    const { story, card } = await this.trackDiscordCreate(async () => {
      const story = await this.taiga.createUserStory({
        subject: buildStorySubject(post.name),
        description: buildStoryDescription({
          body: starter?.content ?? "",
          guildId: post.guildId,
          threadId: post.threadId,
          author: { discordId: author.id, name: author.name },
        }),
        ...(statusId === undefined ? {} : { statusId }),
        tags: [taigaTagForKind(kind)],
      });
      const card = await this.db.taigaCard.create({
        data: {
          taigaStoryId: story.id,
          taigaRef: story.ref,
          guildId: post.guildId,
          channelId: post.parentId ?? "",
          threadId: post.threadId,
          kind,
          title: buildStorySubject(post.name),
          statusName: INITIAL_COLUMN,
          authorDiscordId: author.id,
          authorName: author.name,
        },
      });
      return { story, card };
    });
    this.log.info({ actor: card.authorName, card: `#${story.ref}`, kind }, "Card created from a forum post");
    await this.applyColumnToPost(card, INITIAL_COLUMN).catch((error: unknown) => {
      // The card exists; the post's tags are repaired by the next change.
      this.log.warn({ err: error, errorType: errorType(error), card: `#${story.ref}` }, "Could not tag a new forum post");
    });
    await this.addCategoryTag(card).catch((error: unknown) => {
      // The reconcile sweep adds it later.
      if (error instanceof LinkUnavailableError) return;
      this.log.warn({ err: error, errorType: errorType(error), card: `#${story.ref}` }, "Could not add the category tag to a new forum post");
    });
    await this.notify({ type: "cardCreated", card, storyUrl: this.taiga.storyUrl(card.taigaRef) });
  }

  /** Deleting the post deletes the card. */
  async handleThreadDeleted(threadId: string): Promise<void> {
    const card = await this.db.taigaCard.findUnique({ where: { threadId } });
    if (!card) return;
    // Flag first: the delete we are about to make in Taiga fires a webhook back
    // at us, and it must not be read as somebody declining the card.
    await this.db.taigaCard.update({ where: { id: card.id }, data: { deleting: true } });
    try {
      await this.taiga.deleteUserStory(card.taigaStoryId);
    } catch (error) {
      // A 404 means it is already gone, which is the state we wanted.
      if (!(error instanceof TaigaApiError) || error.status !== 404) {
        this.log.error({ err: error, errorType: errorType(error), threadId }, "Could not delete the card");
        await this.db.taigaCard.update({ where: { id: card.id }, data: { deleting: false } });
        return;
      }
    }
    await this.db.taigaCard.delete({ where: { id: card.id } });
    this.log.info({ actor: card.authorName, card: `#${card.taigaRef}` }, "Card removed with its forum post");
    await this.notify({ type: "postRemoved", card });
  }

  // ---------------------------------------------------------------- Taiga → Discord

  /** Applies one webhook delivery. Returns false when it was a replay. */
  async handleWebhook(payload: TaigaWebhookPayload, fingerprint: string): Promise<boolean> {
    if (payload.action === "test") return true;
    if (!await this.claimDelivery(fingerprint)) return false;
    if (payload.type === "epic") {
      await this.handleEpicEvent(payload);
      return true;
    }
    if (payload.type === "task") {
      await this.handleTaskEvent(payload);
      return true;
    }
    if (payload.type !== "userstory") return true;

    const storyId = payload.data.id;
    let card = await this.findCard(storyId);
    // No await between this check and `importStory` below, so two deliveries
    // arriving together cannot miss each other's import.
    const importing = this.importingStories.get(storyId);
    if (!card && importing) card = await this.cardAfterImport(storyId, importing);

    if (!card) {
      if (payload.action === "delete") return true;
      const { description } = payload.data;
      await this.importStory(storyId, {
        ref: payload.data.ref ?? 0,
        subject: payload.data.subject ?? "",
        statusName: currentColumn(payload),
        tags: storyTags(payload),
        description: description === undefined ? undefined : description ?? "",
        ownerName: webhookActorName(payload),
      });
      return true;
    }

    if (payload.action === "delete") {
      await this.handleCardDeleted(card);
      return true;
    }
    const column = currentColumn(payload);
    if (column && !sameName(column, card.statusName)) await this.applyColumnChange(card, column);
    if (hasNewComment(payload)) await this.syncCardComments(card);
    return true;
  }

  private async handleTaskEvent(payload: TaigaWebhookPayload): Promise<void> {
    const storyId = taskStoryId(payload);
    if (!storyId) return;
    let card = await this.findCard(storyId);
    const importing = this.importingStories.get(storyId);
    if (!card && importing) card = await this.cardAfterImport(storyId, importing);
    if (card) await this.syncCardTasks(card);
  }

  private async handleCardDeleted(card: TaigaCard): Promise<void> {
    if (card.deleting) return; // Our own deletion, already reported.
    if (isShippedColumn(card.statusName)) {
      // Clearing a shipped card off the board is housekeeping, not a rejection:
      // the post keeps its Approved tag and we simply stop tracking it.
      await this.db.taigaCard.delete({ where: { id: card.id } });
      this.log.info({ actor: card.authorName, card: `#${card.taigaRef}` }, "Shipped card cleared off the board");
      await this.notify({ type: "shippedCardRemoved", card });
      return;
    }
    const updated = await this.db.taigaCard.update({ where: { id: card.id }, data: { declinedAt: new Date() } });
    try {
      await this.applyPostState(updated, DECLINED_TAGS, true);
    } catch (error) {
      // Not declined until the post says so: the reconcile sweep will find the
      // card missing from the board again and finish the job.
      await this.db.taigaCard.update({ where: { id: card.id }, data: { declinedAt: null } });
      throw error;
    }
    this.log.info({ actor: card.authorName, card: `#${card.taigaRef}`, lastColumn: card.statusName }, "Card deleted; the post is now marked declined");
    await this.notify({ type: "cardDeclined", card: updated });
  }

  private async applyColumnChange(card: TaigaCard, column: string): Promise<void> {
    const from = card.statusName;
    const updated = await this.db.taigaCard.update({ where: { id: card.id }, data: { statusName: column } });
    try {
      await this.applyColumnToPost(updated, column);
    } catch (error) {
      // Not moved until the post says so: keep the old column, and the
      // reconcile sweep moves it again once Discord is back.
      await this.db.taigaCard.update({ where: { id: card.id }, data: { statusName: from } });
      throw error;
    }
    this.log.info({ actor: card.authorName, card: `#${card.taigaRef}` }, `Card moved from ${from} to ${column}`);
    await this.notify({ type: "cardMoved", card: updated, from, to: column, storyUrl: this.taiga.storyUrl(updated.taigaRef) });
  }

  /** Records a delivery, returning false when this exact body was already applied. */
  private async claimDelivery(fingerprint: string): Promise<boolean> {
    try {
      await this.db.taigaWebhookDelivery.create({ data: { fingerprint } });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
      throw error;
    }
  }

  // ---------------------------------------------------------------- Cards made on the board

  /**
   * Opens a forum post for a tagged card that has none, then copies the card's
   * comments into it. Serialised per story, so a webhook and the reconcile
   * sweep cannot both post it.
   */
  private importStory(storyId: number, candidate: StoryCandidate): Promise<TaigaCard | null> {
    return this.queue(this.importingStories, storyId, () => this.createPostForStory(storyId, candidate));
  }

  private async createPostForStory(storyId: number, candidate: StoryCandidate): Promise<TaigaCard | null> {
    const tracked = await this.findCard(storyId);
    if (tracked) return tracked;
    const settings = await this.settings.get();
    if (!settings.enabled) return null;

    let story = candidate;
    let target = this.importTarget(storyId, story, settings);
    if (!target) return null;
    if (story.description === undefined) {
      story = await this.taiga.getUserStory(storyId);
      // The full read is newer: the card may have moved or been retagged since.
      target = this.importTarget(storyId, story, settings);
      if (!target) return null;
    }
    const { kind, channelId, statusName, tags } = target;

    const title = buildForumPostTitle(story.subject);
    const post = await this.discord.createForumPost({
      channelId,
      title,
      content: buildForumPostContent(story.description ?? ""),
      tags,
    });
    if (!post) return null;

    const card = await this.db.taigaCard.create({
      data: {
        taigaStoryId: storyId,
        taigaRef: story.ref,
        guildId: post.guildId,
        channelId: post.channelId,
        threadId: post.threadId,
        kind,
        title,
        statusName,
        authorDiscordId: null,
        authorName: story.ownerName || "Taiga",
        // The post was opened with it.
        categoryTagged: true,
      },
    });
    this.log.info({ actor: card.authorName, card: `#${card.taigaRef}`, kind }, "Forum post created from a card");
    await this.notify({ type: "postCreatedFromCard", card, storyUrl: this.taiga.storyUrl(card.taigaRef) });
    // The post exists either way; the reconcile sweep copies what is missing.
    try {
      await this.syncCardComments(card);
    } catch (error) {
      if (error instanceof LinkUnavailableError) throw error;
      this.log.warn({ err: error, errorType: errorType(error), card: `#${card.taigaRef}` }, "Could not copy the comments of a card");
    }
    try {
      await this.syncCardTasks(card);
    } catch (error) {
      if (error instanceof LinkUnavailableError) throw error;
      this.log.warn({ err: error, errorType: errorType(error), card: `#${card.taigaRef}` }, "Could not list the tasks of a card");
    }
    return card;
  }

  /** Where a card's post would go, or null when it should not get one. */
  private importTarget(
    storyId: number,
    { statusName, tags }: StoryCandidate,
    settings: TaigaSettings,
  ): { kind: TaigaCardKind; channelId: string; statusName: string; tags: string[] } | null {
    const kind = kindForTaigaTags(tags);
    if (!kind) {
      if (Object.values(TaigaTag).every((wanted) => tags.some((tag) => sameName(tag, wanted)))) {
        this.log.warn({ storyId }, "Card is tagged both bug and suggestion; no forum post was created");
      }
      return null;
    }
    if (!statusName || !shouldImportFromColumn(statusName)) return null;
    const channelId = kind === "BUG" ? settings.bugForumChannelId : settings.suggestionForumChannelId;
    const columnTags = tagsForColumn(statusName);
    if (!channelId || !columnTags) return null;
    return { kind, channelId, statusName, tags: [...new Set([...columnTags, categoryForumTagForKind(kind)])] };
  }

  // ---------------------------------------------------------------- Comments

  /** Forwards the card's comments that its post does not show yet. Serialised per story. */
  private syncCardComments(card: TaigaCard): Promise<void> {
    return this.queue(this.syncingComments, card.taigaStoryId, () => this.forwardComments(card));
  }

  private async forwardComments(card: TaigaCard): Promise<void> {
    const comments = await this.taiga.listUserStoryComments(card.taigaStoryId);
    if (!comments.length) return;
    const rows = await this.db.taigaCardComment.findMany({
      where: { taigaStoryId: card.taigaStoryId },
      select: { taigaCommentId: true },
    });
    const forwarded = new Set(rows.map((row) => row.taigaCommentId));
    for (const comment of comments) {
      if (forwarded.has(comment.id)) continue;
      // An unreachable bot throws here, before anything is recorded, so the
      // reconcile sweep tries again.
      const messageId = await this.discord.postCardComment(
        { threadId: card.threadId, taigaRef: card.taigaRef },
        { authorName: comment.authorName, body: comment.body, createdAt: comment.createdAt },
      );
      if (!messageId) break;
      try {
        await this.db.taigaCardComment.create({
          data: { taigaCommentId: comment.id, taigaStoryId: card.taigaStoryId, cardId: card.id, discordMessageId: messageId },
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      }
      this.log.info({ actor: comment.authorName, card: `#${card.taigaRef}` }, "Card comment forwarded to the forum post");
    }
  }

  // ---------------------------------------------------------------- Tasks

  /**
   * Keeps the post's one task list matching the card: sent with the first task,
   * edited on a change, removed with the last. Serialised per story.
   * `preloaded` spares the read when the caller already has the tasks.
   */
  private syncCardTasks(card: TaigaCard, preloaded?: TaigaTaskView[]): Promise<void> {
    return this.queue(this.syncingTasks, card.taigaStoryId, () => this.showTasks(card.id, preloaded));
  }

  private async showTasks(cardId: string, preloaded?: TaigaTaskView[]): Promise<void> {
    // Read again: an earlier sync in the queue may have recorded a message.
    const card = await this.db.taigaCard.findUnique({ where: { id: cardId } });
    if (!card || card.declinedAt || card.deleting) return;
    const tasks = preloaded ?? await this.taiga.listUserStoryTasks(card.taigaStoryId);
    const post = { threadId: card.threadId, taigaRef: card.taigaRef };
    const about = { actor: card.authorName, card: `#${card.taigaRef}` };

    // As with comments, an unreachable bot throws before anything is recorded,
    // so the reconcile sweep tries again.
    if (!tasks.length) {
      if (card.tasksMessageId) {
        if (!await this.discord.deleteTasksMessage(post, card.tasksMessageId)) return;
        await this.db.taigaCard.update({ where: { id: card.id }, data: { tasksMessageId: null, tasksDigest: null } });
        this.log.info(about, "Task list removed from the forum post");
      } else if (card.tasksDigest !== null) {
        await this.db.taigaCard.update({ where: { id: card.id }, data: { tasksDigest: null } });
      }
      return;
    }

    const digest = tasksDigest(tasks);
    if (card.tasksMessageId && card.tasksDigest === digest) return;
    const messageId = await this.discord.upsertTasksMessage(post, card.tasksMessageId, tasks);
    if (!messageId) return;
    await this.db.taigaCard.update({ where: { id: card.id }, data: { tasksMessageId: messageId, tasksDigest: digest } });
    this.log.info({ ...about, tasks: tasks.length }, "Task list updated in the forum post");
  }

  // ---------------------------------------------------------------- Epics (report only)

  private async handleEpicEvent(payload: TaigaWebhookPayload): Promise<void> {
    const epic: TaigaEpic = {
      id: payload.data.id,
      ref: payload.data.ref ?? 0,
      subject: payload.data.subject ?? "",
      statusName: payload.data.status?.name ?? null,
      isClosed: payload.data.status?.is_closed === true || payload.data.is_closed === true,
    };
    if (payload.action === "delete") {
      await this.db.taigaEpicState.deleteMany({ where: { taigaEpicId: epic.id } });
      return;
    }
    await this.recordEpic(epic, { announce: true });
  }

  /**
   * Stores the epic's state and announces genuine transitions. Both the webhook
   * and the reconcile sweep funnel through here, so a change is announced once
   * regardless of which path noticed it first.
   */
  private async recordEpic(epic: TaigaEpic, { announce }: { announce: boolean }): Promise<void> {
    const previous = await this.db.taigaEpicState.findUnique({ where: { taigaEpicId: epic.id } });
    const unchanged = previous
      && previous.isClosed === epic.isClosed
      && (previous.statusName ?? null) === epic.statusName
      && previous.subject === epic.subject;
    await this.db.taigaEpicState.upsert({
      where: { taigaEpicId: epic.id },
      create: { taigaEpicId: epic.id, ref: epic.ref, subject: epic.subject, statusName: epic.statusName, isClosed: epic.isClosed },
      update: { ref: epic.ref, subject: epic.subject, statusName: epic.statusName, isClosed: epic.isClosed },
    });
    if (!announce || unchanged) return;

    const action = !previous ? "created" : epic.isClosed && !previous.isClosed ? "closed" : "updated";
    const related = action === "closed" ? await this.relatedCards(epic.id) : [];
    await this.notify({ type: "epic", epic, action, relatedCards: related, epicUrl: this.taiga.epicUrl(epic.ref) });
  }

  private async relatedCards(epicId: number): Promise<TaigaCard[]> {
    try {
      const stories = await this.taiga.epicUserStories(epicId);
      if (!stories.length) return [];
      return this.db.taigaCard.findMany({ where: { taigaStoryId: { in: stories.map(({ id }) => id) } } });
    } catch (error) {
      this.log.warn({ err: error, errorType: errorType(error), epicId }, "Could not list the stories of an epic");
      return [];
    }
  }

  // ---------------------------------------------------------------- Reconcile

  /**
   * Repairs anything the webhook missed — a delivery lost while the bot was
   * restarting, or a failed handler — and gives tagged cards that have no post
   * one. Safe to run on a timer.
   */
  async reconcile(): Promise<void> {
    const settings = await this.settings.get();
    if (!settings.enabled) return;

    const allTracked = await this.db.taigaCard.findMany();
    const tracked = allTracked.filter((card) => card.declinedAt === null && !card.deleting);
    let remote: TaigaStory[] | null = null;
    try {
      remote = await this.taiga.listUserStories();
    } catch (error) {
      this.log.warn({ err: error, errorType: errorType(error) }, "Board unreachable; skipping deletion checks");
    }

    const actions = reconcileCards(
      tracked.map(({ taigaStoryId, statusName, declinedAt }) => ({ taigaStoryId, statusName, declinedAt })),
      remote ?? [],
      { remoteComplete: remote !== null },
    );
    let repaired = 0;
    let discordUnavailable = false;
    const removedStoryIds = new Set<number>();
    for (const action of actions) {
      const card = tracked.find((item) => item.taigaStoryId === action.taigaStoryId);
      if (!card) continue;
      if (action.type === "missing") removedStoryIds.add(card.taigaStoryId);
      try {
        if (action.type === "moved") await this.applyColumnChange(card, action.to);
        else await this.handleCardDeleted(card);
        repaired += 1;
      } catch (error) {
        // Every remaining step needs Discord too; the next sweep after the
        // gateway is back picks them all up.
        if (error instanceof LinkUnavailableError) {
          this.log.debug({ pending: actions.length - repaired }, "Discord is not reachable; reconcile will finish once it is");
          discordUnavailable = true;
          break;
        }
        this.log.error({ err: error, errorType: errorType(error), card: `#${card.taigaRef}`, action: action.type }, "Reconcile step failed");
      }
    }
    if (repaired) this.log.info({ repaired }, "Reconcile repaired card state");

    let checked = 0;
    for (const card of tracked) {
      if (discordUnavailable) break;
      if (card.categoryTagged || removedStoryIds.has(card.taigaStoryId)) continue;
      try {
        if (await this.addCategoryTag(card)) checked += 1;
      } catch (error) {
        if (error instanceof LinkUnavailableError) {
          this.log.debug({ reason: error.message }, "Discord is not reachable; category tags will be added once it is");
          discordUnavailable = true;
        } else {
          this.log.warn({ err: error, errorType: errorType(error), card: `#${card.taigaRef}` }, "Could not add the category tag to a post");
        }
      }
    }
    if (checked) this.log.info({ checked }, "Category tags checked on existing posts");

    if (remote !== null && !discordUnavailable) {
      const stories = new Map(remote.map((story) => [story.id, story]));
      // Declined and half-deleted rows count as tracked: they already have a post.
      for (const { id } of findImportableStories(allTracked.map((card) => card.taigaStoryId), remote)) {
        const story = stories.get(id)!;
        try {
          await this.importStory(id, { ...story, description: undefined });
        } catch (error) {
          if (error instanceof LinkUnavailableError) {
            this.log.debug({ reason: error.message }, "Discord is not reachable; cards will be posted once it is");
            discordUnavailable = true;
            break;
          }
          this.log.error({ err: error, errorType: errorType(error), card: `#${story.ref}` }, "Could not create a forum post for a card");
        }
      }
    }

    if (remote !== null && !discordUnavailable) {
      // Cards posted just now are not in this list; their comments came with them.
      for (const card of tracked) {
        if (removedStoryIds.has(card.taigaStoryId)) continue;
        try {
          await this.syncCardComments(card);
        } catch (error) {
          if (error instanceof LinkUnavailableError) {
            this.log.debug({ reason: error.message }, "Discord is not reachable; comments will be forwarded once it is");
            discordUnavailable = true;
            break;
          }
          this.log.warn({ err: error, errorType: errorType(error), card: `#${card.taigaRef}` }, "Could not forward the comments of a card");
        }
      }
    }

    if (remote !== null && !discordUnavailable) {
      await this.reconcileTasks(tracked.filter((card) => !removedStoryIds.has(card.taigaStoryId)));
    }

    await this.reconcileEpics(settings.epicsSeededAt !== null);
  }

  private async reconcileTasks(cards: TaigaCard[]): Promise<void> {
    let tasks: TaigaTask[];
    try {
      tasks = await this.taiga.listProjectTasks();
    } catch (error) {
      this.log.warn({ err: error, errorType: errorType(error) }, "Could not read the tasks");
      return;
    }
    const byStory = new Map<number, TaigaTask[]>();
    for (const task of tasks) {
      if (task.userStoryId === null) continue;
      const list = byStory.get(task.userStoryId);
      if (list) list.push(task);
      else byStory.set(task.userStoryId, [task]);
    }
    for (const card of cards) {
      try {
        await this.syncCardTasks(card, byStory.get(card.taigaStoryId) ?? []);
      } catch (error) {
        if (error instanceof LinkUnavailableError) {
          this.log.debug({ reason: error.message }, "Discord is not reachable; task lists will be updated once it is");
          break;
        }
        this.log.warn({ err: error, errorType: errorType(error), card: `#${card.taigaRef}` }, "Could not update the task list of a card");
      }
    }
  }

  private async reconcileEpics(seeded: boolean): Promise<void> {
    let epics: TaigaEpic[];
    try {
      epics = await this.taiga.listEpics();
    } catch (error) {
      this.log.warn({ err: error, errorType: errorType(error) }, "Could not read the epics");
      return;
    }
    for (const epic of epics) {
      // The first sweep after enabling records what already exists without
      // announcing it, so switching the feature on is never a burst of embeds.
      await this.recordEpic(epic, { announce: seeded });
    }
    // Only prune against a non-empty list: an empty result would otherwise wipe
    // every record, and the next sweep would re-announce them all as new.
    const ids = epics.map(({ id }) => id);
    if (ids.length) await this.db.taigaEpicState.deleteMany({ where: { taigaEpicId: { notIn: ids } } });
    if (!seeded) await this.settings.markEpicsSeeded();
  }

  // ---------------------------------------------------------------- Helpers

  /** Holds back webhook lookups while a forum post's card is being created. */
  private async trackDiscordCreate<T>(work: () => Promise<T>): Promise<T> {
    const run = work();
    const settled = run.then(() => undefined, () => undefined);
    this.pendingDiscordCreates.add(settled);
    try {
      return await run;
    } finally {
      this.pendingDiscordCreates.delete(settled);
    }
  }

  /**
   * The card for a story. A miss while cards are still being created from forum
   * posts is checked again afterwards: Taiga's `create` webhook can arrive
   * before the row is committed.
   */
  private async findCard(storyId: number): Promise<TaigaCard | null> {
    const where = { where: { taigaStoryId: storyId } };
    // Taken before the query, so a create that finishes during it is still seen.
    const before = [...this.pendingDiscordCreates];
    const card = await this.db.taigaCard.findUnique(where);
    if (card) return card;
    const waiting = [...before, ...this.pendingDiscordCreates];
    if (!waiting.length) return null;
    await Promise.allSettled(waiting);
    return this.db.taigaCard.findUnique(where);
  }

  /** Lets a half-done import finish, so a delivery applies to the card it makes. */
  private async cardAfterImport(storyId: number, importing: Promise<unknown>): Promise<TaigaCard | null> {
    await importing.catch(() => null);
    return this.db.taigaCard.findUnique({ where: { taigaStoryId: storyId } });
  }

  /** Runs `work` after whatever is already queued under the same story. */
  private queue<T>(queued: Map<number, Promise<T>>, storyId: number, work: () => Promise<T>): Promise<T> {
    const previous: Promise<unknown> = queued.get(storyId) ?? Promise.resolve();
    const run = previous.then(work, work);
    queued.set(storyId, run);
    const release = () => { if (queued.get(storyId) === run) queued.delete(storyId); };
    run.then(release, release);
    return run;
  }

  private kindForChannel(parentId: string | null, bugForumId: string, suggestionForumId: string): TaigaCardKind | null {
    if (!parentId) return null;
    if (bugForumId && parentId === bugForumId) return "BUG";
    if (suggestionForumId && parentId === suggestionForumId) return "SUGGESTION";
    return null;
  }

  private async statusIdFor(columnName: string): Promise<number | undefined> {
    try {
      const statuses = await this.taiga.statuses();
      const match = statuses.find((status) => sameName(status.name, columnName));
      if (!match) {
        this.log.warn({ column: columnName }, "The board has no column with this name");
        return undefined;
      }
      return match.id;
    } catch (error) {
      this.log.warn({ err: error, errorType: errorType(error), column: columnName }, "Could not read the board statuses");
      return undefined;
    }
  }

  private async applyColumnToPost(card: TaigaCard, column: string): Promise<void> {
    const tags = tagsForColumn(column);
    if (!tags) {
      this.log.warn({ card: `#${card.taigaRef}`, column }, "Unknown column; leaving the post's tags alone");
      return;
    }
    await this.applyPostState(card, tags, shouldArchiveForColumn(column));
  }

  /**
   * Gives the post its forum's `Bug` or `Suggestion` tag, once: the row
   * remembers it unless Discord failed. True when it was recorded.
   */
  private async addCategoryTag(card: TaigaCard): Promise<boolean> {
    const done = await this.discord.addPostTags(
      { channelId: card.channelId, threadId: card.threadId, taigaRef: card.taigaRef },
      [categoryForumTagForKind(card.kind)],
    );
    if (done) await this.db.taigaCard.update({ where: { id: card.id }, data: { categoryTagged: true } });
    return done;
  }

  /**
   * Has the bot retag the post. Discord's own failures are logged there and
   * never undo a card; only the bot being unreachable is passed on, so the
   * caller can leave the row as it was for the reconcile sweep.
   */
  private async applyPostState(card: TaigaCard, tags: string[], archived: boolean): Promise<void> {
    try {
      await this.discord.applyPostState(
        { channelId: card.channelId, threadId: card.threadId, taigaRef: card.taigaRef },
        { tags, archived },
      );
    } catch (error) {
      if (error instanceof LinkUnavailableError) throw error;
      this.log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Updating the forum post failed");
    }
  }

  /** Configuration health for the `/config` page: board names that do not resolve. */
  async health(): Promise<HealthReport> {
    const settings = await this.settings.get();
    const problems: string[] = [];
    const missingColumns: string[] = [];

    const trackedCards = await this.db.taigaCard.count({ where: { declinedAt: null } });
    try {
      const statuses = await this.taiga.statuses(true);
      for (const column of KNOWN_COLUMNS) {
        if (!statuses.some((status) => sameName(status.name, column))) missingColumns.push(column);
      }
    } catch (error) {
      problems.push(`Taiga API unreachable (${errorType(error)})`);
    }
    if (!isKnownColumn(INITIAL_COLUMN)) problems.push("The initial column is not part of the tag mapping");

    return { enabled: settings.enabled, trackedCards, missingColumns, problems };
  }

  /** Removes webhook idempotency keys past their retention window. */
  async cleanupDeliveries(retentionDays: number, now = new Date()): Promise<number> {
    const receivedBefore = new Date(now.getTime() - retentionDays * 86_400_000);
    const result = await this.db.taigaWebhookDelivery.deleteMany({ where: { receivedAt: { lt: receivedBefore } } });
    return result.count;
  }
}
