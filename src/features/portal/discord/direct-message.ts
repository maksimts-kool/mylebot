import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError, EmbedBuilder, type Client,
} from "discord.js";
import { errorType } from "../../../core/errors.js";
import { appLogger } from "../../../core/logger.js";
import type { DirectMessageInput, SendDirectMessage } from "../api/routes.js";

/** One layout for every site DM: what happened, the facts, then a button to the page. */
export function renderDirectMessage(input: DirectMessageInput) {
  const embed = new EmbedBuilder().setTitle(input.title).setDescription(input.message);
  if (input.color !== undefined) embed.setColor(input.color);
  if (input.url) embed.setURL(input.url);
  if (input.fields?.length) {
    embed.addFields(input.fields.map((field) => ({ name: field.name, value: field.value, inline: field.inline ?? false })));
  }
  const components = input.url && input.buttonLabel
    ? [new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(input.buttonLabel).setURL(input.url),
      )]
    : [];
  return { embeds: [embed], components };
}

/**
 * Sends a Discord DM on behalf of the store-owners site. Discord code 50007
 * means the recipient has DMs closed or shares no guild with the bot.
 */
export function createDirectMessageSender(client: Client): SendDirectMessage {
  return async (input) => {
    if (!client.isReady()) return { ok: false, status: 503, error: "discord_not_ready" };
    let recipient: { recipientName?: string } = {};
    try {
      const user = await client.users.fetch(input.discordId);
      recipient = { recipientName: user.displayName };
      await user.send(renderDirectMessage(input));
      return { ok: true, ...recipient };
    } catch (error) {
      if (error instanceof DiscordAPIError && error.code === 50007) return { ok: false, status: 422, error: "dms_closed", ...recipient };
      appLogger().warn({ category: "portal", err: error, errorType: errorType(error) }, "Could not deliver the site notification DM");
      return { ok: false, status: 502, error: "dm_send_failed", ...recipient };
    }
  };
}
