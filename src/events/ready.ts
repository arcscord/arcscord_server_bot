import { createEvent } from "arcscord";
import { pingCommand } from "#/commands/ping";
import { sendCommand } from "#/commands/send";

export const readyEvent = createEvent({
  event: "clientReady",
  run: async(ctx) => {
    const [err] = await ctx.client.loadCommands([
      pingCommand,
      sendCommand,
    ]);
    if (err !== null) {
      return ctx.error(err);
    }
    return ctx.ok(true);
  },
});