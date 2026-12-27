import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { createServer } from "node:http";
import { shouldHandle } from "./filter";
import type { Store } from "./store";

/** GitHub caps payloads at 25 MB. */
const MAX_BODY = 25 * 1024 * 1024;

export type ServerOptions = {
  isReady: () => boolean;
  /** Without it, only the health check is served. */
  github?: {
    secret: string;
    store: Store;
    handle: (name: string, payload: unknown) => Promise<void>;
    onError: (error: unknown, delivery: { id: string; name: string }) => void;
  };
};

async function readBody(request: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) {
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function isSigned(body: Buffer, secret: string, header: unknown): boolean {
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const received = Buffer.from(typeof header === "string" ? header : "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function createHttpServer({ isReady, github }: ServerOptions): Server {
  // Events are handled one at a time, in the order they arrive
  let queue = Promise.resolve();

  async function receive(request: IncomingMessage): Promise<[status: number, text: string]> {
    if (request.url === "/health") {
      return isReady() ? [200, "ok"] : [503, "starting"];
    }
    if (!github || request.url !== "/webhooks/github") {
      return [404, "not found"];
    }
    if (request.method !== "POST") {
      return [405, "method not allowed"];
    }
    const body = await readBody(request);
    if (!body) {
      return [413, "payload too large"];
    }
    if (!isSigned(body, github.secret, request.headers["x-hub-signature-256"])) {
      return [401, "invalid signature"];
    }
    const { "x-github-event": name, "x-github-delivery": id } = request.headers;
    if (typeof name !== "string" || typeof id !== "string") {
      return [400, "missing headers"];
    }
    let payload: Parameters<typeof shouldHandle>[1];
    try {
      payload = JSON.parse(body.toString("utf8")) as typeof payload;
    } catch {
      return [400, "invalid JSON, the content type of the webhook must be application/json"];
    }
    if (!shouldHandle(name, payload)) {
      return [200, "ignored"];
    }
    if (!github.store.addDelivery(id)) {
      return [200, "already received"];
    }
    queue = queue.then(() => github.handle(name, payload)).catch((error: unknown) => {
      github.store.removeDelivery(id);
      github.onError(error, { id, name });
    });
    return [202, "accepted"];
  }

  return createServer((request, response) => {
    receive(request).then(([status, text]) => {
      // The rest of a refused body is not read
      response.writeHead(status, { "content-type": "text/plain", ...(status === 413 && { connection: "close" }) }).end(text);
    }, () => {
      response.destroy();
    });
  });
}