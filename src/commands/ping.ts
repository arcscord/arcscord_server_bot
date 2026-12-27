import { createCommand } from "arcscord";
export const pingCommand = createCommand({
  slash: {
    name: "ping",
    description: "Get a pong !",
  },
  run: (ctx) => {
    return ctx.reply("Pong !");
  },
});