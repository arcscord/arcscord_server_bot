import { readFileSync } from "node:fs";
import type { MessageCreateOptions } from "discord.js";
import { Client, MessageFlags, MessagePayload, PermissionsBitField } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendCommand } from "./send";
import { parseMessageJson } from "../utils/message_json";

const release = readFileSync("examples/release.json", "utf8");

type RunOptions = { admin?: boolean; message?: string; json?: string; sendError?: Error };

async function run({ admin = true, message, json, sendError }: RunOptions) {
  const send = vi.fn<[MessageCreateOptions], Promise<{ url: string }>>(() => {
    return sendError ? Promise.reject(sendError) : Promise.resolve({ url: "https://discord.com/message" });
  });
  const editReply = vi.fn<[string], Promise<unknown>>(() => Promise.resolve([null, true]));
  const fetchChannel = vi.fn(() => Promise.resolve({ isSendable: () => true, send }));
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(json))));
  await sendCommand.run({
    interaction: {
      channelId: "1",
      memberPermissions: new PermissionsBitField(admin ? "Administrator" : "ManageGuild"),
    },
    options: { message, json: json === undefined ? undefined : { url: "https://cdn", size: json.length } },
    client: { channels: { fetch: fetchChannel } },
    editReply,
  } as unknown as Parameters<typeof sendCommand.run>[0]);
  return { send, reply: editReply.mock.calls[0][0] };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("send command", () => {
  it("refuses non administrators", async() => {
    const { send, reply } = await run({ admin: false, message: "hi" });
    expect(send).not.toHaveBeenCalled();
    expect(reply).toContain("Only administrators");
  });

  it("requires exactly one source", async() => {
    expect((await run({})).send).not.toHaveBeenCalled();
    expect((await run({ message: "hi", json: release })).send).not.toHaveBeenCalled();
  });

  it("sends text and json messages", async() => {
    expect((await run({ message: "hi" })).send).toHaveBeenCalledWith({ content: "hi" });
    const { send, reply } = await run({ json: release });
    expect(send.mock.calls[0][0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(reply).toContain("Message sent");
  });

  it("reports invalid files and discord errors", async() => {
    expect((await run({ json: "{" })).reply).toContain("Invalid JSON file");
    expect((await run({ message: "hi", sendError: new Error("Missing Access") })).reply).toContain("Missing Access");
  });
});

describe("parseMessageJson", () => {
  it("keeps collapsibles untouched in the body sent to Discord", () => {
    const client = new Client({ intents: [] });
    const target = { client } as unknown as ConstructorParameters<typeof MessagePayload>[0];
    const body = new MessagePayload(target, parseMessageJson(release)).resolveBody().body;
    expect(body).toMatchObject({ ...JSON.parse(release), flags: MessageFlags.IsComponentsV2 });
  });

  it("accepts a list or a single component", () => {
    const component = { type: 10, content: "hi" };
    expect(parseMessageJson(JSON.stringify([component])).components).toEqual([component]);
    expect(parseMessageJson(JSON.stringify(component)).components).toEqual([component]);
  });

  it("does not force components v2 on classic messages", () => {
    expect(parseMessageJson("{\"content\":\"hi\"}").flags).toBe(0);
  });

  it("refuses empty messages", () => {
    expect(() => parseMessageJson("{}")).toThrow("empty");
  });
});