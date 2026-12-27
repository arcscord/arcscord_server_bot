import { ArcClient } from "arcscord";
import { env } from "#/utils/env";
import { readyEvent } from "#/events/ready";
import { startHttpServer } from "#/github";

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
  startHttpServer(client);
}

// As the main process of a container, node ignores this signal unless it is handled
process.once("SIGTERM", () => {
  void client.destroy().finally(() => process.exit(0));
});

void main();