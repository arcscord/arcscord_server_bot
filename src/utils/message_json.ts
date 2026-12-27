/* eslint-disable camelcase -- Discord API field names */
import type { APIMessageTopLevelComponent, MessageCreateOptions } from "discord.js";
import { MessageFlags } from "discord.js";
import { z } from "zod";

// Only the outer shape is checked, Discord validates the content of components and embeds
const componentSchema = z.object({ type: z.number().int() }).passthrough();

const messageSchema = z.object({
  content: z.string().optional(),
  embeds: z.array(z.object({}).passthrough()).optional(),
  components: z.array(componentSchema).optional(),
  flags: z.number().int().nonnegative().optional(),
  allowed_mentions: z.object({
    parse: z.array(z.enum(["everyone", "roles", "users"])).optional(),
    roles: z.array(z.string()).optional(),
    users: z.array(z.string()).optional(),
  }).optional(),
});

/**
 * Parse a raw Discord API message: a full message object, a list of components or a single component.
 * The components v2 flag is added when the message only has components.
 * @throws if the JSON is not a valid message
 */
export function parseMessageJson(json: string): MessageCreateOptions {
  let data: unknown = JSON.parse(json);
  if (Array.isArray(data)) {
    data = { components: data };
  } else if (componentSchema.safeParse(data).success) {
    data = { components: [data] };
  }

  const message = messageSchema.parse(data);
  const hasLegacyContent = Boolean(message.content) || Boolean(message.embeds?.length);
  const hasComponents = Boolean(message.components?.length);
  if (!hasLegacyContent && !hasComponents) {
    throw new Error("The message is empty");
  }

  let flags = message.flags ?? 0;
  if (!hasLegacyContent) {
    flags |= MessageFlags.IsComponentsV2;
  }

  return {
    content: message.content,
    embeds: message.embeds,
    components: message.components as unknown as APIMessageTopLevelComponent[] | undefined,
    flags,
    allowedMentions: message.allowed_mentions,
  };
}