import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { createServer } from "node:http";
import { shouldHandle } from "./filter";
import type { Store } from "./store";

/** Far above usual events. Bodies are read before their signature is checked, so it also bounds memory. */
const MAX_BODY = 5 * 1024 * 1024;
const MAX_CONNECTIONS = 50;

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

function isSigned(body: Buffer, secret: string, header: string): boolean {
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const received = Buffer.from(header);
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
    const signature = request.headers["x-hub-signature-256"];
    if (typeof signature !== "string" || !/^sha256=[\da-f]{64}$/.test(signature)) {
      return [401, "invalid signature"];
    }
    const body = await readBody(request);
    if (!body) {
      return [413, "payload too large"];
    }
    if (!isSigned(body, github.secret, signature)) {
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
    // The delivery id is not signed: the signature is, so a captured request cannot be sent again
    if (!github.store.addDelivery(signature)) {
      return [200, "already received"];
    }
    queue = queue.then(() => github.handle(name, payload)).catch((error: unknown) => {
      github.store.removeDelivery(signature);
      github.onError(error, { id, name });
    });
    return [202, "accepted"];
  }

  const server = createServer({ requestTimeout: 15_000 }, (request, response) => {
    receive(request).then(([status, text]) => {
      // The rest of a refused body is not read
      response.writeHead(status, { "content-type": "text/plain", ...((status === 413 || status === 401) && { connection: "close" }) }).end(text);
    }, () => {
      response.destroy();
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  return server;
}