/* eslint-disable camelcase -- Discord API field names */
import { createCommand } from "arcscord";
import type { MessageCreateOptions } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { ZodError } from "zod";
import { parseMessageJson } from "#/utils/message_json";

const MAX_JSON_SIZE = 256 * 1024;

function formatError(prefix: string, error: unknown): string {
  let details = error instanceof Error ? error.message : String(error);
  if (error instanceof ZodError) {
    details = error.issues.map(issue => `${issue.path.join(".") || "root"}: ${issue.message}`).join("\n");
  }
  return `${prefix}\n\`\`\`\n${details.slice(0, 1800)}\n\`\`\``;
}

export const sendCommand = createCommand({
  slash: {
    name: "send",
    description: "Send a message with the bot",
    contexts: ["guild"],
    integrationTypes: ["guildInstall"],
    defaultMemberPermissions: "Administrator",
    options: {
      message: {
        type: "string",
        description: "Text of the message",
        max_length: 2000,
      },
      json: {
        type: "attachment",
        description: "JSON file of the message, supports components v2",
      },
      channel: {
        type: "channel",
        description: "Where to send the message, current channel by default",
        channel_types: ["guildText", "guildAnnouncement", "publicThread", "privateThread", "announcementThread"],
      },
    },
  },
  preReply: "ephemeral",
  run: async(ctx) => {
    // Servers can override the default permissions of a command, so check it again
    if (!ctx.interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return ctx.editReply("Only administrators can use this command.");
    }

    const { message, json, channel: target } = ctx.options;
    if (Boolean(message) === Boolean(json)) {
      return ctx.editReply("Provide either `message` or `json`.");
    }

    let payload: MessageCreateOptions = { content: message };
    if (json) {
      if (json.size > MAX_JSON_SIZE) {
        return ctx.editReply("The JSON file is too large (max 256 KB).");
      }
      try {
        const response = await fetch(json.url);
        if (!response.ok) {
          throw new Error(`Download failed with status ${response.status}`);
        }
        payload = parseMessageJson(await response.text());
      } catch (error) {
        return ctx.editReply(formatError("Invalid JSON file:", error));
      }
    }

    try {
      const channel = await ctx.client.channels.fetch(target?.id ?? ctx.interaction.channelId);
      if (!channel?.isSendable()) {
        return await ctx.editReply("I can't send messages in this channel.");
      }
      const sent = await channel.send(payload);
      return await ctx.editReply(`Message sent: ${sent.url}`);
    } catch (error) {
      return ctx.editReply(formatError("Discord refused the message:", error));
    }
  },
});