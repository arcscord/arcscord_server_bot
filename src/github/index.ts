/* eslint-disable camelcase -- GitHub API field names */
import type { ArcClient } from "arcscord";
import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { MessageCreateOptions, SendableChannels } from "discord.js";
import { env } from "#/utils/env";
import { createHandler } from "./handler";
import type { References } from "./references";
import { parseReferences } from "./references";
import type { V2Message } from "./render";
import { createHttpServer } from "./server";
import { Store } from "./store";
import type { ReviewComment, ReviewEvent } from "./types";

type ApiReviewComment = ReviewComment & { original_line: number | null };

async function github(path: string, body?: object): Promise<Response> {
  const response = await fetch(`https://api.github.com/${path}`, {
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
    headers: {
      "accept": "application/vnd.github+json",
      "user-agent": "github-logs",
      ...(env.GITHUB_TOKEN && { authorization: `Bearer ${env.GITHUB_TOKEN}` }),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub responded with status ${response.status}`);
  }
  return response;
}

async function fetchReviewComments(event: ReviewEvent): Promise<ReviewComment[]> {
  const path = `repos/${event.repository.full_name}/pulls/${event.pull_request.number}/reviews/${event.review.id}/comments?per_page=100`;
  const comments = await (await github(path)).json() as ApiReviewComment[];
  return comments.map(comment => ({ ...comment, line: comment.line ?? comment.original_line }));
}

async function resolveReferences(repo: string, references: string[]): Promise<References> {
  const response = await github("markdown", { mode: "gfm", context: repo, text: references.join("\n\n") });
  return parseReferences(references, await response.text());
}

type MessageOptions = { flags: MessageFlags.IsComponentsV2 } & Pick<MessageCreateOptions, "components" | "allowedMentions">;
const toOptions = ({ components, allowed_mentions }: V2Message): MessageOptions => ({
  flags: MessageFlags.IsComponentsV2, components, allowedMentions: allowed_mentions,
});

/** Starts the health check, and the GitHub logs if they are configured. */
export function startHttpServer(client: ArcClient): void {
  const { GITHUB_WEBHOOK_SECRET: secret, GITHUB_LOG_CHANNEL_ID: channelId } = env;
  const logError = (message: string, error: unknown): void => {
    client.logger.error(`${message}: ${error instanceof Error ? error.message : String(error)}`);
  };

  async function getChannel(): Promise<SendableChannels> {
    const channel = await client.channels.fetch(channelId ?? "");
    if (!channel?.isSendable()) {
      throw new Error("The bot can't send messages in the GitHub log channel");
    }
    return channel;
  }

  let options: Parameters<typeof createHttpServer>[0]["github"];
  if (secret && channelId) {
    const store = new Store(env.DATABASE_PATH);
    options = {
      secret,
      store,
      handle: createHandler({
        store,
        send: async(message) => (await (await getChannel()).send(toOptions(message))).id,
        edit: async(messageId, message) => {
          try {
            await (await getChannel()).messages.edit(messageId, toOptions(message));
            return true;
          } catch (error) {
            if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage) {
              return false;
            }
            throw error;
          }
        },
        // Events are still worth logging without these details
        reviewComments: event => fetchReviewComments(event).catch((error: unknown) => {
          logError("Failed to fetch review comments", error);
          return [];
        }),
        resolveReferences: (repo, references) => resolveReferences(repo, references).catch((error: unknown) => {
          logError("Failed to resolve GitHub references", error);
          return new Map();
        }),
      }),
      onError: (error, { id, name }) => logError(`Failed to log GitHub event ${name} (delivery ${id})`, error),
    };
  } else {
    client.logger.info("GitHub logs are disabled, GITHUB_WEBHOOK_SECRET and GITHUB_LOG_CHANNEL_ID are not set");
  }

  createHttpServer({ isReady: () => client.isReady(), github: options }).listen(env.PORT, () => {
    client.logger.info(`HTTP server listening on port ${env.PORT}`);
  });
}