import { ChannelType, type Client } from "discord.js";
import { errorType } from "../../../core/errors.js";
import { LinkUnavailableError } from "../../../core/link.js";
import type { Logger } from "../../../core/logger.js";
import type { TaigaBotPort } from "../link.js";
import { postNotice, renderCommentEmbed } from "./notifications.js";
import { MAX_APPLIED_TAGS, applyForumState, fetchForumChannel, resolveTagIds } from "./tags.js";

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
        const wasArchived = thread.archived ?? false;
        if (wasArchived) await thread.setArchived(false);
        try {
          const sent = await thread.send({ embeds: [renderCommentEmbed(comment)] });
          return sent.id;
        } finally {
          if (wasArchived) await thread.setArchived(true).catch(() => undefined);
        }
      } catch (error) {
        log.error({ threadId: card.threadId, err: error, errorType: errorType(error) }, "Posting a card comment failed");
        return null;
      }
    },

    async notify(channelId, notice) {
      requireReady();
      await postNotice(client, channelId, notice);
    },
  };
}
