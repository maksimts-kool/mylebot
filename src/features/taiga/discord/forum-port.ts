import { ChannelType, DiscordAPIError, RESTJSONErrorCodes, type AnyThreadChannel, type Client } from "discord.js";
import { errorType } from "../../../core/errors.js";
import { LinkUnavailableError } from "../../../core/link.js";
import type { Logger } from "../../../core/logger.js";
import type { TaigaBotPort } from "../link.js";
import { postNotice, renderCommentEmbed, renderTasksEmbed } from "./notifications.js";
import { MAX_APPLIED_TAGS, addForumTags, applyForumState, fetchForumChannel, resolveTagIds } from "./tags.js";

function isUnknownMessage(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage;
}

/** Discord rejects changes inside an archived post, so one is reopened just long enough. */
async function whileOpen<T>(thread: AnyThreadChannel, work: () => Promise<T>): Promise<T> {
  const wasArchived = thread.archived ?? false;
  if (wasArchived) await thread.setArchived(false);
  try {
    return await work();
  } finally {
    if (wasArchived) await thread.setArchived(true).catch(() => undefined);
  }
}

/** The Taiga integration's hands in Discord: reading, opening and retagging posts, and the notifications channel. */
export function taigaBotPort(client: Client, parentLog: Logger): TaigaBotPort {
  const log = parentLog.child({ category: "taiga" });

  function requireReady(): void {
    if (!client.isReady()) throw new LinkUnavailableError("Discord is not connected");
  }

  return {
    async readForumPost(threadId) {
      requireReady();
      const thread = await client.channels.fetch(threadId).catch(() => null);
      if (!thread?.isThread()) return { starter: null, author: null };
      const starter = await thread.fetchStarterMessage().catch(() => null);
      const author = starter?.author ?? (thread.ownerId ? await client.users.fetch(thread.ownerId).catch(() => null) : null);
      return {
        starter: starter ? { content: starter.content } : null,
        author: author ? { id: author.id, name: author.displayName || author.username } : null,
      };
    },

    async applyPostState(card, state) {
      requireReady();
      try {
        const forum = await fetchForumChannel(client, card.channelId);
        const thread = await client.channels.fetch(card.threadId).catch(() => null);
        if (!forum || !thread || thread.type !== ChannelType.PublicThread) {
          log.warn({ threadId: card.threadId }, "Forum post is no longer reachable; skipping tag update");
          return;
        }
        const { missing } = await applyForumState(thread, forum, state);
        if (missing.length) log.warn({ channelId: card.channelId, missingTags: missing }, "Forum is missing tags the board maps to");
      } catch (error) {
        log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Updating the forum post failed");
      }
    },

    async addPostTags(card, tags) {
      requireReady();
      const unreachable = () => {
        log.warn({ threadId: card.threadId }, "Forum post is no longer reachable; no tags were added");
        return true;
      };
      try {
        // Fetched without swallowing errors: a failure to read must not pass for a deleted post.
        const forum = await client.channels.fetch(card.channelId);
        const thread = await client.channels.fetch(card.threadId);
        if (forum?.type !== ChannelType.GuildForum || thread?.type !== ChannelType.PublicThread) return unreachable();
        const { missing } = await addForumTags(thread, forum, tags);
        if (missing.length) log.warn({ channelId: card.channelId, missingTags: missing }, "Forum is missing tags the board maps to");
        return true;
      } catch (error) {
        if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel) return unreachable();
        log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Adding tags to a forum post failed");
        return false;
      }
    },

    async createForumPost(input) {
      requireReady();
      try {
        const forum = await fetchForumChannel(client, input.channelId);
        if (!forum) {
          log.warn({ channelId: input.channelId }, "Forum is not reachable; no post was created for the card");
          return null;
        }
        const { ids, missing } = resolveTagIds(forum, input.tags);
        if (missing.length) log.warn({ channelId: forum.id, missingTags: missing }, "Forum is missing tags the board maps to");
        const thread = await forum.threads.create({
          name: input.title,
          // The text comes from the board and must not be able to ping anyone.
          message: { content: input.content, allowedMentions: { parse: [] } },
          appliedTags: ids.slice(0, MAX_APPLIED_TAGS),
        });
        return { guildId: forum.guildId, channelId: forum.id, threadId: thread.id };
      } catch (error) {
        log.error({ channelId: input.channelId, err: error, errorType: errorType(error) }, "Creating a forum post failed");
        return null;
      }
    },

    async postCardComment(card, comment) {
      requireReady();
      try {
        const thread = await client.channels.fetch(card.threadId).catch(() => null);
        if (!thread?.isThread()) {
          log.warn({ threadId: card.threadId }, "Forum post is no longer reachable; skipping a comment");
          return null;
        }
        const sent = await whileOpen(thread, () => thread.send({ embeds: [renderCommentEmbed(comment)] }));
        return sent.id;
      } catch (error) {
        log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Posting a card comment failed");
        return null;
      }
    },

    async upsertTasksMessage(card, messageId, tasks) {
      requireReady();
      try {
        const thread = await client.channels.fetch(card.threadId).catch(() => null);
        if (!thread?.isThread()) {
          log.warn({ threadId: card.threadId }, "Forum post is no longer reachable; skipping its task list");
          return null;
        }
        const payload = { embeds: [renderTasksEmbed(tasks)], allowedMentions: { parse: [] } };
        return await whileOpen(thread, async () => {
          if (messageId) {
            try {
              await thread.messages.edit(messageId, payload);
              return messageId;
            } catch (error) {
              // Somebody deleted the list; anything else is a real failure.
              if (!isUnknownMessage(error)) throw error;
            }
          }
          return (await thread.send(payload)).id;
        });
      } catch (error) {
        log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Updating a task list failed");
        return null;
      }
    },

    async deleteTasksMessage(card, messageId) {
      requireReady();
      try {
        const thread = await client.channels.fetch(card.threadId).catch(() => null);
        if (!thread?.isThread()) return true;
        await whileOpen(thread, () => thread.messages.delete(messageId));
        return true;
      } catch (error) {
        if (isUnknownMessage(error)) return true;
        log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Removing a task list failed");
        return false;
      }
    },

    async notify(channelId, notice) {
      requireReady();
      await postNotice(client, channelId, notice);
    },
  };
}
