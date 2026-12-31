/* eslint-disable camelcase -- GitHub API field names */
import { createHmac } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, MessagePayload } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldHandle } from "./filter";
import fixtures from "./fixtures.json";
import { createHandler } from "./handler";
import { findReferences, linkReferences, parseReferences } from "./references";
import type { V2Message } from "./render";
import * as render from "./render";
import { createHttpServer } from "./server";
import { Store } from "./store";
import type { PullRequestEvent, WorkflowRunEvent } from "./types";

const SHA = "a".repeat(40);
const REPO = "arcscord/arcscord";
const sender = { ...fixtures.push.sender, type: "User" };
const repository = { ...fixtures.push.repository, private: false, default_branch: "main" };
const bot = { ...sender, login: "chatgpt-codex-connector[bot]", type: "Bot" };
const pushEvent = { ...fixtures.push, repository, sender, ref: "refs/heads/main", after: SHA };

function prEvent(action: string, changes: Partial<PullRequestEvent["pull_request"]> = {}): PullRequestEvent {
  return {
    ...fixtures.pull_request,
    action,
    repository,
    pull_request: {
      ...fixtures.pull_request.pull_request, state: "open", merged: false, merged_at: null, updated_at: "2026-12-27T11:00:00Z",
      head: { ref: "feat/x", sha: SHA }, user: sender, ...changes,
    },
  };
}

function runEvent(conclusion: string | null, changes: Partial<WorkflowRunEvent["workflow_run"]> = {}): WorkflowRunEvent {
  return {
    action: conclusion ? "completed" : "in_progress",
    repository,
    sender,
    workflow_run: {
      id: 10, workflow_id: 1, run_attempt: 1, name: "CI", event: "push", head_sha: SHA,
      status: conclusion ? "completed" : "in_progress", conclusion, html_url: "https://github.com/run", ...changes,
    },
  };
}

type Node = {
  type: number; content?: string; accessory?: Node; components?: Node[]; items?: { label: string; components: Node[] }[];
};
function measure(nodes: Node[]): { components: number; text: number } {
  const total = { components: 0, text: 0 };
  const visit = (node: Node): void => {
    total.components++;
    if (node.type === 10) {
      expect(node.content).toBeTruthy();
      total.text += node.content?.length ?? 0;
    }
    if (node.items) {
      expect(node.items.length).toBeGreaterThan(0);
      expect(node.items.length).toBeLessThanOrEqual(10);
      expect(node.items.every(item => item.label && item.label.length <= 100)).toBe(true);
    }
    [...node.accessory ? [node.accessory] : [], ...node.components ?? [], ...(node.items ?? []).flatMap(item => item.components)].forEach(visit);
  };
  nodes.forEach(visit);
  return total;
}

describe("render", () => {
  const huge = "## Part\n```ts\n" + "code();\n".repeat(9000) + "```\n";
  const ci = Array.from({ length: 30 }, () => ({ name: "w".repeat(90), conclusion: "failure", html_url: "https://github.com/run" }));
  const bodies: [string, string | null][] = [
    ["null", null], ["empty", ""], ["short", "Hello"], ["huge", huge.repeat(15)], ["one line", "z".repeat(60000)],
  ];
  const real = "real";

  it.each([[real, real] as [string, string | null], ...bodies])("stays within Discord limits with a %s body", (_, value) => {
    const body = (current: string): string => value === real ? current : value ?? "";
    const nullable = (current: string): string | null => value === real ? current : value;
    const comment = { ...fixtures.pull_request_review.comments[0], body: body("Hi") };
    const commit = { ...pushEvent.commits[0], message: `${"x".repeat(300)}\n\n${body("Hi")}` };
    const messages = [
      render.push({ ...pushEvent, commits: Array.from({ length: 60 }, () => commit) }, ci),
      render.pullRequest(prEvent("opened", { title: "*".repeat(256), body: nullable(fixtures.pull_request.pull_request.body) }), ci),
      render.release({ ...fixtures.release, release: { ...fixtures.release.release, body: nullable(fixtures.release.release.body) } }),
      render.issue({ ...fixtures.issues, issue: { ...fixtures.issues.issue, body: nullable(fixtures.issues.issue.body) } }),
      render.issueComment({ ...fixtures.issue_comment, comment: { ...fixtures.issue_comment.comment, body: body("Hi") } }),
      render.review(
        { ...fixtures.pull_request_review, review: { ...fixtures.pull_request_review.review, body: nullable("Hi") } },
        Array.from({ length: 80 }, () => comment)
      ),
    ];
    for (const message of messages) {
      const { components, text } = measure(message.components as unknown as Node[]);
      expect(components).toBeLessThanOrEqual(40);
      expect(text).toBeLessThanOrEqual(4000);
      expect(message.allowed_mentions).toEqual({ parse: [] });
    }
  });

  it("lists workflows in a collapsible, failures first", () => {
    const run = (name: string, conclusion: string | null) => ({ name, conclusion, html_url: "https://github.com/run" });
    const items = (...runs: Parameters<typeof run>[]) => {
      const { components } = render.pullRequest(prEvent("opened", { body: null }), runs.map(args => run(...args))).components[0] as unknown as Node;
      return components?.find(node => node.type === 24)?.items;
    };
    expect(items()).toBeUndefined();
    expect(items(["CI", "success"], ["CodeQL", null])).toMatchObject([{ label: "⏳ CI running", description: "1/2 workflows passed" }]);
    expect(items(["CI", "success"], ["CodeQL", "failure"], ["Docs", null])).toMatchObject([{
      label: "❌ CI failed",
      description: "Failed: CodeQL",
      components: [{ content: ["❌ [CodeQL]", "✅ [CI]", "⏳ [Docs]"].map(line => `${line}(https://github.com/run)`).join("\n") }],
    }]);
  });

  it("escapes titles and hides email addresses", () => {
    const title = "[x](https://evil.test) @everyone";
    expect(JSON.stringify(render.pullRequest(prEvent("opened", { title })))).not.toContain(title);
    const commit = { ...pushEvent.commits[0], message: "fix\n\nCo-authored-by: Someone <someone@example.com>" };
    expect(JSON.stringify(render.push({ ...pushEvent, commits: [commit] }))).not.toContain("someone@example.com");
  });

  it("neutralizes hostile content", () => {
    const comment = (body: string): string => JSON.stringify(render.issueComment({
      ...fixtures.issue_comment, comment: { ...fixtures.issue_comment.comment, body },
    }));
    for (const url of ["https://evil.test", "https://github.com@evil.test", "https://github.com.evil.test", "https://evilgithub.com"]) {
      expect(comment(`[a [https://github.com]](${url})`)).not.toContain(`](${url}`);
    }
    expect(comment("[docs](https://docs.github.com/en)")).toContain("[docs](https://docs.github.com/en)");
    expect(comment("@everyone @here <@123> <<b>@&456> </ban:789> <t:0:R> <a:x:1>")).not.toMatch(/@everyone|@here|<@|<\/ban|<t:0|<a:x/);
    expect(JSON.stringify(render.pullRequest(prEvent("opened", { title: "https://evil.test", head: { ref: "a`<@123>`b" } }))))
      .toContain("`a'<@123>'b`");
    const file = { path: "a`](https://evil.test) [`b", line: 1, body: "hi", html_url: "https://github.com/x" };
    expect(JSON.stringify(render.review(fixtures.pull_request_review, [file]))).not.toContain("`](https://evil");
  });

  it.each(["\n", "\n   ", "<a ", "<!--", "](", "[", "\n>", "\n```"])("stays fast with a body full of %j", (part) => {
    const start = performance.now();
    render.pullRequest(prEvent("opened", { body: part.repeat(125_000 / part.length) }));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("keeps generics but removes HTML", () => {
    expect(render.githubMarkdown("<details><summary>A</summary>Array<string></details>")).toBe("AArray<string>");
  });
});

describe("filter", () => {
  it("only accepts pushes on the default branch", () => {
    expect(shouldHandle("push", pushEvent)).toBe(true);
    expect(shouldHandle("push", { ...pushEvent, ref: "refs/heads/feat/x" })).toBe(true);
    expect(shouldHandle("push", { ...pushEvent, ref: "refs/tags/v1.0.0" })).toBe(false);
    expect(shouldHandle("push", { ...pushEvent, ref: "refs/heads/feat/x", commits: [] })).toBe(false);
    expect(shouldHandle("push", { ...pushEvent, deleted: true })).toBe(false);
  });

  it("ignores bot comments and codex commands, not bot pull requests", () => {
    const comment = { ...fixtures.issue_comment, repository };
    expect(shouldHandle("issue_comment", comment)).toBe(true);
    expect(shouldHandle("issue_comment", { ...comment, sender: bot })).toBe(false);
    expect(shouldHandle("issue_comment", { ...comment, comment: { body: "@codex review" } })).toBe(false);
    expect(shouldHandle("pull_request_review", { ...fixtures.pull_request_review, repository, sender: bot })).toBe(false);
    expect(shouldHandle("pull_request", { ...prEvent("opened"), sender: bot })).toBe(true);
  });

  it("ignores private repositories, other CI events and other triggers", () => {
    expect(shouldHandle("push", { ...pushEvent, repository: { ...repository, private: true } })).toBe(false);
    expect(shouldHandle("workflow_run", runEvent("success"))).toBe(true);
    expect(shouldHandle("workflow_run", runEvent("failure", { event: "schedule" }))).toBe(false);
    for (const name of ["check_run", "check_suite", "workflow_job", "status", "ping"]) {
      expect(shouldHandle(name, { ...runEvent("failure"), action: "completed" })).toBe(false);
    }
  });
});

describe("stars and forks", () => {
  const starEvent = { action: "created", repository: { ...repository, stargazers_count: 1 }, sender, starred_at: "2026-12-27T12:00:00Z" };
  const forkEvent = {
    repository: { ...repository, forks_count: 2 },
    sender,
    forkee: { full_name: "someone/arcscord", html_url: "https://github.com/someone/arcscord", created_at: "2026-12-27T12:00:00Z" },
  };

  it("logs new ones, not removed stars or private repositories", async() => {
    expect(shouldHandle("star", starEvent)).toBe(true);
    expect(shouldHandle("star", { ...starEvent, action: "deleted" })).toBe(false);
    expect(shouldHandle("fork", forkEvent)).toBe(true);
    expect(shouldHandle("fork", { ...forkEvent, repository: { ...repository, private: true } })).toBe(false);

    const { send, handle } = setup();
    await handle("star", starEvent);
    await handle("fork", forkEvent);
    const [[star], [fork]] = send.mock.calls;
    expect(JSON.stringify(star)).toMatch(/starred.*1 star /);
    expect(JSON.stringify(fork)).toMatch(/someone\/arcscord.*2 forks/);
    measure([star, fork].flatMap(message => message.components) as unknown as Node[]);
  });
});

function setup() {
  const store = new Store(":memory:");
  let id = 0;
  const send = vi.fn<[V2Message], Promise<string>>(() => Promise.resolve(String(++id)));
  const edit = vi.fn<[string, V2Message], Promise<boolean>>(() => Promise.resolve(true));
  const resolveReferences = vi.fn((_: string, references: string[]) => Promise.resolve(
    new Map(references.map(reference => [reference, reference === "#21" ? "https://github.com/arcscord/arcscord/pull/21" : null]))
  ));
  const handle = createHandler({ store, send, edit, reviewComments: () => Promise.resolve([]), resolveReferences });
  const lastEdit = (): string => JSON.stringify(edit.mock.calls[edit.mock.calls.length - 1]);
  return { store, send, edit, handle, lastEdit, resolveReferences };
}

describe("handler", () => {
  it("keeps one message per pull request", async() => {
    const { send, edit, handle, lastEdit } = setup();
    await handle("pull_request", prEvent("opened"));
    await handle("pull_request", prEvent("synchronize", { commits: 9 }));
    await handle("pull_request", prEvent("closed", { state: "closed", merged: true, merged_at: "2026-12-27T12:00:00Z" }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(lastEdit()).toContain("Merged");
  });

  it("ignores late events and updates of unknown pull requests", async() => {
    const { send, edit, handle } = setup();
    await handle("pull_request", prEvent("synchronize"));
    expect(send).not.toHaveBeenCalled();
    await handle("pull_request", prEvent("opened", { updated_at: "2026-12-27T12:00:00Z" }));
    await handle("pull_request", prEvent("edited", { title: "old", updated_at: "2026-12-27T11:00:00Z" }));
    expect(edit).not.toHaveBeenCalled();
  });

  it("keeps one card per branch when a commit is pushed to several", async() => {
    const { send, edit, handle } = setup();
    await handle("push", pushEvent);
    await handle("push", { ...pushEvent, ref: "refs/heads/env/prod" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(edit).not.toHaveBeenCalled();
    expect(JSON.stringify(send.mock.calls[1])).toContain("`env/prod`");
    await handle("workflow_run", runEvent("success"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it("sends the card again when its message was deleted", async() => {
    const { store, send, edit, handle } = setup();
    await handle("pull_request", prEvent("opened"));
    edit.mockResolvedValueOnce(false);
    await handle("pull_request", prEvent("edited", { title: "new" }));
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.card(`pr:${REPO}#77`)?.messageId).toBe("2");
  });

  it("only shows CI on existing cards", async() => {
    const { send, edit, handle, lastEdit } = setup();
    await handle("workflow_run", runEvent(null));
    expect(send).not.toHaveBeenCalled();
    await handle("push", pushEvent);
    expect(JSON.stringify(send.mock.calls)).toContain("CI running");
    await handle("workflow_run", runEvent("failure"));
    expect(lastEdit()).toContain("CI failed");
    // Late event, then a re-run
    await handle("workflow_run", runEvent(null));
    expect(edit).toHaveBeenCalledTimes(1);
    await handle("workflow_run", runEvent("success", { run_attempt: 2 }));
    expect(lastEdit()).toContain("CI passed");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("references", () => {
  const comment = (body: string) => render.issueComment({ ...fixtures.issue_comment, comment: { ...fixtures.issue_comment.comment, body } });

  it("finds references, except in code, links and package names", () => {
    expect(findReferences(comment("#1, (#2) a/b#3 @user. #1"))).toEqual(["#1", "#2", "a/b#3", "@user"]);
    const ignored = "`#1` ```\n#2\n``` [#3](https://github.com/x) https://x.test/#4 a@b.c x#5 #6a @arcscord/components @everyone";
    expect(findReferences(comment(ignored))).toEqual([]);
    const commit = { ...pushEvent.commits[0], message: "Merge pull request #80 from a/b" };
    expect(findReferences(render.push({ ...pushEvent, commits: [commit] }))).toEqual(["#80"]);
  });

  it("only links existing references, to GitHub", () => {
    const html = [
      "<p dir=\"auto\"><a class=\"issue-link js-issue-link\" data-url=\"https://github.com/a/b/issues/1\""
        + " href=\"https://github.com/a/b/pull/1\">#1</a></p>",
      "<p dir=\"auto\">#2</p>",
      "<p dir=\"auto\"><a class=\"user-mention\" href=\"https://evil.test\">@user</a></p>",
    ].join("\n");
    const references = parseReferences(["#1", "#2", "@user"], html);
    expect([...references.values()]).toEqual(["https://github.com/a/b/pull/1", null, null]);
    expect(JSON.stringify(linkReferences(comment("#1 #2 @user"), references))).toContain("[#1](https://github.com/a/b/pull/1) #2 @user");
    expect(() => parseReferences(["#1"], html)).toThrow();
  });

  it("never exceeds the text limit", () => {
    const url = "https://github.com/arcscord/arcscord/pull/1";
    const message = linkReferences(render.pullRequest(prEvent("opened", { body: "#1 ".repeat(3000) })), new Map([["#1", url]]));
    expect(measure(message.components as unknown as Node[]).text).toBeLessThanOrEqual(4000);
    expect(JSON.stringify(message)).toContain(`[#1](${url})`);
  });

  it("asks GitHub once per reference", async() => {
    const { send, handle, resolveReferences } = setup();
    await handle("pull_request", prEvent("opened", { body: "Closes #21, not #99999" }));
    await handle("workflow_run", runEvent("success"));
    await handle("workflow_run", runEvent("failure", { run_attempt: 2 }));
    expect(resolveReferences).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls)).toContain("[#21](https://github.com/arcscord/arcscord/pull/21), not #99999");
  });
});

describe("server", () => {
  const secret = "0123456789abcdef";
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
  });

  async function start(handle = vi.fn(() => Promise.resolve())) {
    const onError = vi.fn();
    server = createHttpServer({ isReady: () => true, github: { secret, store: new Store(":memory:"), handle, onError } }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async(id: string, payload: unknown = pushEvent, key = secret): Promise<number> => {
      const body = JSON.stringify(payload);
      const signature = createHmac("sha256", key).update(body).digest("hex");
      const headers = { "x-github-event": "push", "x-github-delivery": id, "x-hub-signature-256": `sha256=${signature}` };
      return (await fetch(`${url}/webhooks/github`, { method: "POST", body, headers })).status;
    };
    return { handle, onError, url, post };
  }

  it("rejects bad signatures and handles each delivery once", async() => {
    const { handle, url, post } = await start();
    expect((await fetch(`${url}/health`)).status).toBe(200);
    expect((await fetch(`${url}/webhooks/github`, { method: "POST", body: "{}" })).status).toBe(401);
    expect(await post("1", pushEvent, "wrong")).toBe(401);
    expect(handle).not.toHaveBeenCalled();
    expect(await post("1")).toBe(202);
    expect(await post("1")).toBe(200);
    // Same signed body under another delivery id
    expect(await post("3")).toBe(200);
    expect(await post("2", { ...pushEvent, deleted: true })).toBe(200);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("accepts a redelivery after a failure", async() => {
    const { handle, onError, post } = await start(vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error("Missing Access")));
    expect(await post("1")).toBe(202);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(await post("1")).toBe(202);
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(2));
  });
});

it("reaches Discord unchanged through discord.js", () => {
  const { flags, components } = render.push(pushEvent);
  const target = { client: new Client({ intents: [] }) } as unknown as ConstructorParameters<typeof MessagePayload>[0];
  const { body } = new MessagePayload(target, { flags: flags as 32768, components }).resolveBody();
  expect(body).toMatchObject({ flags: 1 << 15, components });
});