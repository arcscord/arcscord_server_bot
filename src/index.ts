import { ArcClient } from "arcscord";
import { env } from "#/utils/env";
import { readyEvent } from "#/events/ready";

const client = new ArcClient(env.TOKEN, {
  intents: [
    "GuildMessages",
    "GuildMembers",
    "Guilds",
    "MessageContent",
    "DirectMessages",
    "DirectMessageReactions",
    "GuildMessageReactions",
  ],
});

async function main(): Promise<void> {
  const [err] = await client.loadEvents([
    readyEvent,
  ]);
  if (err !== null) {
    throw err;
  }

  await client.login();
}

void main();