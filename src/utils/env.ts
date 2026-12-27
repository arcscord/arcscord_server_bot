import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  TOKEN: z.string(),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_PATH: z.string().default("data/bot.db"),
  GITHUB_WEBHOOK_SECRET: z.string().min(16).optional(),
  GITHUB_LOG_CHANNEL_ID: z.string().regex(/^\d+$/).optional(),
  GITHUB_TOKEN: z.string().optional(),
}).refine(env => Boolean(env.GITHUB_WEBHOOK_SECRET) === Boolean(env.GITHUB_LOG_CHANNEL_ID), {
  message: "GITHUB_WEBHOOK_SECRET and GITHUB_LOG_CHANNEL_ID must be set together",
});
// An empty variable counts as not set
const data = envSchema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== "")));
if (!data.success) {
  throw data.error;
}
export const env = data.data;