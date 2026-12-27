/* eslint-disable camelcase -- GitHub API field names */
import type { ArcClient } from "arcscord";
import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { MessageCreateOptions, SendableChannels } from "discord.js";
import { env } from "#/utils/env";
import { createHandler } from "./handler";
import type { V2Message } from "./render";
import { createHttpServer } from "./server";
import { Store } from "./store";
import type { ReviewComment, ReviewEvent } from "./types";

type ApiReviewComment = ReviewComment & { original_line: number | null };

/** The review is still worth logging without its comments, so a failure is not an error. */
async function fetchReviewComments(event: ReviewEvent, onError: (error: unknown) => void): Promise<ReviewComment[]> {
  const path = `repos/${event.repository.full_name}/pulls/${event.pull_request.number}/reviews/${event.review.id}/comments?per_page=100`;
  try {
    const response = await fetch(`https://api.github.com/${path}`, {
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
    return (await response.json() as ApiReviewComment[]).map(comment => ({ ...comment, line: comment.line ?? comment.original_line }));
  } catch (error) {
    onError(error);
    return [];
  }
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

  let github: Parameters<typeof createHttpServer>[0]["github"];
  if (secret && channelId) {
    const store = new Store(env.DATABASE_PATH);
    github = {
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
        reviewComments: event => fetchReviewComments(event, error => logError("Failed to fetch review comments", error)),
      }),
      onError: (error, { id, name }) => logError(`Failed to log GitHub event ${name} (delivery ${id})`, error),
    };
  } else {
    client.logger.info("GitHub logs are disabled, GITHUB_WEBHOOK_SECRET and GITHUB_LOG_CHANNEL_ID are not set");
  }

  createHttpServer({ isReady: () => client.isReady(), github }).listen(env.PORT, () => {
    client.logger.info(`HTTP server listening on port ${env.PORT}`);
  });
}