/* eslint-disable camelcase -- Discord and GitHub API field names */
/* GitHub events to Discord components v2 messages. Pure functions, without runtime dependencies. */
import type { APIComponentInContainer, APIMessageTopLevelComponent, APITextDisplayComponent } from "discord.js";
import type {
  ForkEvent, IssueCommentEvent, IssuesEvent, PullRequestEvent, PushEvent, ReleaseEvent, Repository, ReviewComment, ReviewEvent,
  StarEvent, User, Workflow
} from "./types";

type Item = { label: string; description?: string; expanded?: boolean; text: string };
export type V2Message = { flags: number; components: APIMessageTopLevelComponent[]; allowed_mentions: { parse: [] } };

export const LIMITS = { text: 4000, components: 40, items: 10, label: 100 };
const COLORS = { push: 0x5865F2, merged: 0x8957E5, open: 0x3FB950, closed: 0xDA3633, release: 0xD29922, comment: 0x4E5058, star: 0xE3B341 };

export const cut = (value: string, max: number): string => value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
/** Invisible, stops Discord from recognizing some syntax. */
const ZWSP = "\u200b";
/** Titles are external text: no markdown or mention may go through. */
const plain = (value: string): string => value.replace(/\s+/g, " ").replace(/[\\*_~`|<>[\]()#@]/g, "\\$&").replace(/:\/\//g, `:${ZWSP}//`);
/** Branches and files can have a backtick in their name. */
const code = (value: string): string => `\`${value.replace(/`/g, "'").replace(/\s+/g, " ")}\``;
export const link = (label: string, url: string): string => `[${label}](${url.replace(/[()\s]/g, char => `%${char.charCodeAt(0).toString(16)}`)})`;
const time = (iso: string, style = "R"): string => `<t:${Math.floor(Date.parse(iso) / 1000)}:${style}>`;
const text = (content: string): APITextDisplayComponent => ({ type: 10, content });
const buttons = (...list: [label: string, url: string][]): APIComponentInContainer => ({
  type: 1,
  components: list.map(([label, url]) => ({ type: 2, style: 5, label, url })),
});

/** Cuts at a line end and closes a code block left open. */
function cutMarkdown(value: string, max: number): string {
  if (value.length <= max) {
    return value;
  }
  const head = value.slice(0, max - 6);
  const lines = head.slice(0, head.lastIndexOf("\n") > 0 ? head.lastIndexOf("\n") : undefined).trimEnd();
  return `${lines}${(lines.match(/^```/gm)?.length ?? 0) % 2 ? "\n```" : ""}\n…`;
}

/** Only known tags: `Array<string>` must stay readable. */
const TAGS = "details|summary|br|p|img|a|sub|sup|h[1-6]|ul|ol|li|code|pre|kbd|blockquote|div|span|picture|source|strong|em|b|i"
  + "|table|thead|tbody|tr|td|th|hr|relative-time";
const HTML_TAGS = new RegExp(`</?(?:${TAGS})(?:\\s[^>]*)?/?>`, "gi");

/** Long enough to fill a message, short enough to keep the regular expressions fast. */
const MAX_SOURCE = 20_000;
export const TRUSTED_URL = /^https:\/\/(?:[\w-]+\.)*github\.com(?:[/?#]|$)/;

/** Anyone can write on a public repository: no hidden link destination, mention, emoji, command or timestamp. */
function sanitize(value: string): string {
  return value
    .replace(/\]\(\s*<?([^\s)>]*)/g, (match, url: string) => TRUSTED_URL.test(url) ? match : `] ${match.slice(1)}`)
    .replace(/<(?=[@#:/]|a:|t:|id:)/g, `<${ZWSP}`)
    .replace(/@(?=everyone|here)/g, `@${ZWSP}`);
}

/** Adapts GitHub markdown to what Discord can display. */
export function githubMarkdown(value: string): string {
  return sanitize(value
    .slice(0, MAX_SOURCE)
    .replace(/\r/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(HTML_TAGS, "")
    .replace(/^([ \t]*)- \[ \] /gm, "$1- ☐ ")
    .replace(/^([ \t]*)- \[x\] /gim, "$1- ☑ ")
    .replace(/^#{4,6} /gm, "### ")
    .replace(/\n{3,}/g, "\n\n")
    .trim());
}

/** Splits a document into its `##` sections, one per collapsible item. */
export function sections(markdown: string): { title: string; body: string }[] {
  return githubMarkdown(markdown).split(/^## /m).slice(1).map((part) => {
    const [title, ...body] = part.split("\n");
    return { title: title.trim(), body: body.join("\n").trim() };
  }).filter(section => section.title && section.body);
}

/** The 4000 characters are shared by the whole message, items split what is left. */
function collapsible(items: Item[], budget: number): APIComponentInContainer {
  let left = budget;
  const kept = items.slice(0, LIMITS.items);
  return {
    type: 24,
    items: kept.map((item, index) => {
      const content = cutMarkdown(item.text, Math.floor(left / (kept.length - index)));
      left -= content.length;
      return {
        label: cut(item.label, LIMITS.label),
        ...(item.description && { description: cut(item.description, LIMITS.label) }),
        ...(item.expanded && { expanded: true }),
        components: [text(content)],
      };
    }),
  };
}

/** Kept free in long messages for the URLs of the references, added afterwards. */
const LINKS_ROOM = 400;

function message(accent: number, sender: User, head: string, body: (budget: number) => APIComponentInContainer[], footer: string): V2Message {
  return {
    flags: 1 << 15,
    allowed_mentions: { parse: [] },
    components: [{
      type: 17,
      accent_color: accent,
      components: [
        {
          type: 9,
          components: [text(head)],
          accessory: { type: 11, media: { url: sender.avatar_url }, description: sender.login },
        },
        ...body(LIMITS.text - LINKS_ROOM - head.length - footer.length - 4),
        text(`-# ${footer}`),
      ],
    }],
  };
}
const repoLink = (repo: Repository): string => link(repo.full_name, repo.html_url);
const plural = (count: number, word: string): string => `${count} ${word}${count > 1 ? "s" : ""}`;

const PASSED = ["success", "skipped", "neutral"];
function ciIcon({ conclusion }: Workflow): string {
  if (!conclusion) {
    return "⏳";
  }
  if (conclusion === "cancelled") {
    return "🚫";
  }
  return PASSED.includes(conclusion) ? "✅" : "❌";
}

/** The label gives the overall state, the content lists the workflows. */
function ciItems(workflows: Workflow[]): Item[] {
  if (!workflows.length) {
    return [];
  }
  const withIcon = (icon: string): Workflow[] => workflows.filter(run => ciIcon(run) === icon);
  const failed = withIcon("❌");
  const [label] = [
    ...(failed.length ? ["❌ CI failed"] : []),
    ...(withIcon("⏳").length ? ["⏳ CI running"] : []),
    ...(withIcon("🚫").length ? ["🚫 CI cancelled"] : []),
    "✅ CI passed",
  ];
  return [{
    label,
    description: failed.length
      ? `Failed: ${failed.map(run => run.name).join(", ")}`
      : `${withIcon("✅").length}/${plural(workflows.length, "workflow")} passed`,
    // Failures first, as the list can be cut
    text: [...failed, ...workflows.filter(run => !failed.includes(run))]
      .map(run => `${ciIcon(run)} ${link(plain(cut(run.name, 50)), run.html_url)}`).join("\n"),
  }];
}

/** Trailers contain email addresses. */
const TRAILERS = /^(?:co-authored-by|signed-off-by):.*$/gim;
const commitBody = (message: string): string => githubMarkdown(message.split("\n").slice(1).join("\n").replace(TRAILERS, ""));

export function push(event: PushEvent, ci: Workflow[] = []): V2Message {
  const branch = event.ref.replace("refs/heads/", "");
  const shown = event.commits.slice(-8);
  const list = shown.map(commit => `${link(`\`${commit.id.slice(0, 7)}\``, commit.url)} ${plain(cut(commit.message.split("\n")[0], 90))}`);
  if (event.commits.length > shown.length) {
    list.unshift(`-# ${plural(event.commits.length - shown.length, "older commit")} not shown`);
  }
  const detailed = shown.filter(commit => commitBody(commit.message));
  return message(
    COLORS.push,
    event.sender,
    `### ${link(plural(event.commits.length, "new commit"), event.compare)}\n${code(branch)}`,
    (budget) => {
      const lines = list.join("\n");
      const items = [
        ...ciItems(ci),
        ...(detailed.length
          ? [{
            label: "Commit details",
            description: plural(detailed.length, "extended message"),
            text: detailed.map(commit => `**${plain(commit.message.split("\n")[0])}**\n${commitBody(commit.message)}`).join("\n\n"),
          }]
          : []),
      ];
      return [
        text(lines),
        ...(items.length ? [collapsible(items, budget - lines.length)] : []),
        buttons(["Compare", event.compare]),
      ];
    },
    `${repoLink(event.repository)} · ${event.sender.login} · ${time(event.commits[event.commits.length - 1].timestamp)}`
  );
}

/** One message per pull request, edited on each event. */
export function pullRequest(event: PullRequestEvent, ci: Workflow[] = []): V2Message {
  const pr = event.pull_request;
  const state = pr.merged ? "Merged" : pr.state === "closed" ? "Closed" : pr.draft ? "Draft" : "Open";
  const status = [
    `**${state}** ${time(pr.merged_at ?? (pr.state === "closed" && pr.closed_at || pr.created_at))}`,
    `+${pr.additions} −${pr.deletions} in ${plural(pr.changed_files, "file")}`,
    plural(pr.commits, "commit"),
  ].join(" · ");
  // The sender is whoever triggered the event, not always the author
  const author = pr.user ?? event.sender;
  const description = githubMarkdown(pr.body ?? "");
  const found = sections(description);
  const parts = found.length || !description ? found : [{ title: "Description", body: description }];
  const items = [...ciItems(ci), ...parts.map(part => ({ label: part.title, text: part.body }))];
  return message(
    pr.merged ? COLORS.merged : pr.state === "closed" ? COLORS.closed : pr.draft ? COLORS.comment : COLORS.open,
    author,
    `### ${link(`#${pr.number} ${plain(pr.title)}`, pr.html_url)}\n${code(pr.head.ref)} → ${code(pr.base.ref)}`,
    budget => [
      text(status),
      ...(items.length ? [collapsible(items, budget - status.length)] : []),
      buttons(["Open pull request", pr.html_url], ["Files changed", `${pr.html_url}/files`]),
    ],
    `${repoLink(event.repository)} · ${author.login}`
  );
}

export function release(event: ReleaseEvent): V2Message {
  const { release: data } = event;
  const body = data.body ?? "";
  const parts = sections(body);
  const intro = githubMarkdown(body).replace(/^# .*\n+/, "").split(/^## /m)[0].trim();
  return message(
    COLORS.release,
    event.sender,
    `## ${link(plain(`${event.repository.name} ${data.tag_name}`), data.html_url)}${intro && `\n${cutMarkdown(intro, parts.length ? 600 : 2000)}`}`,
    budget => [
      ...(parts.length ? [collapsible(parts.map((part, index) => ({ label: part.title, expanded: index === 0, text: part.body })), budget)] : []),
      buttons(["Full release notes", data.html_url]),
    ],
    `${repoLink(event.repository)} · ${data.prerelease ? "pre-release · " : ""}${time(data.published_at)}`
  );
}

export function issue(event: IssuesEvent): V2Message {
  const { issue: data } = event;
  const date = event.action === "opened" ? data.created_at : data.updated_at ?? data.created_at;
  // Issue forms generate `###` titles, and empty fields that are not worth displaying
  const parts = sections((data.body ?? "").replace(/^### /gm, "## "))
    .filter(part => part.title !== "Checks" && !/^(?:_No response_|```\w*\s*```)$/.test(part.body));
  const body = !parts.length && !/^#{2,3} /m.test(data.body ?? "")
    ? githubMarkdown(data.body ?? "")
    : parts.map(part => `**${plain(part.title)}**\n${part.body}`).join("\n");
  const labels = data.labels.map(label => code(label.name)).join(" ");
  return message(
    event.action === "closed" ? COLORS.closed : COLORS.open,
    event.sender,
    `### ${link(`#${data.number} ${plain(data.title)}`, data.html_url)}\nIssue ${event.action ?? "opened"}${labels && ` · ${labels}`}`,
    () => [...(event.action === "closed" ? [] : [text(cutMarkdown(body || "-# No description", 800))]), buttons(["Open issue", data.html_url])],
    `${repoLink(event.repository)} · ${event.sender.login} · ${time(date)}`
  );
}

/** Quotes are useless in a log. */
const comment = (body: string, max: number): string => cutMarkdown(githubMarkdown(body).replace(/^>.*\n?/gm, "").trim(), max);

export function issueComment(event: IssueCommentEvent): V2Message {
  const { issue: target, comment: data } = event;
  const kind = target.pull_request ? "pull request" : "issue";
  return message(
    COLORS.comment,
    event.sender,
    `### 💬 ${link(`#${target.number} ${plain(target.title)}`, data.html_url)}\n${comment(data.body, 600) || "-# No text"}`,
    () => [buttons(["View comment", data.html_url], [`Open ${kind}`, target.html_url])],
    `${repoLink(event.repository)} · ${event.sender.login} · ${time(data.created_at)}`
  );
}

/** One message per review, `comments` are not part of the event. */
export function review(event: ReviewEvent, comments: ReviewComment[] = []): V2Message {
  const { pull_request: pr, review: data } = event;
  const [label, color] = ({
    approved: ["✅ Approved", COLORS.open],
    changes_requested: ["🔁 Changes requested", COLORS.closed],
  } as Record<string, [string, number]>)[data.state.toLowerCase()] ?? ["💬 Reviewed", COLORS.comment];
  const shown = comments.slice(0, 5);
  const lines = shown.map((item) => {
    const location = `${item.path.split("/").pop()}${item.line ? `:${item.line}` : ""}`;
    return `${link(code(location), item.html_url)}\n${comment(item.body, 300)}`;
  });
  if (comments.length > shown.length) {
    lines.push(`-# ${plural(comments.length - shown.length, "more comment")}`);
  }
  return message(
    color,
    event.sender,
    `### ${label}: ${link(`#${pr.number} ${plain(pr.title)}`, data.html_url)}${data.body ? `\n${comment(data.body, 600)}` : ""}`,
    () => [...(lines.length ? [text(lines.join("\n"))] : []), buttons(["View review", data.html_url])],
    `${repoLink(event.repository)} · ${event.sender.login} · ${time(data.submitted_at)}`
  );
}

const userLink = (user: User): string => link(plain(user.login), user.html_url);

export function star(event: StarEvent): V2Message {
  const { repository, sender } = event;
  const count = repository.stargazers_count;
  return message(
    COLORS.star,
    sender,
    `### ⭐ New star\n${userLink(sender)} starred ${repoLink(repository)}`,
    () => [],
    [...(count ? [plural(count, "star")] : []), ...(event.starred_at ? [time(event.starred_at)] : [])].join(" · ") || repository.name
  );
}

export function fork(event: ForkEvent): V2Message {
  const { repository, sender, forkee } = event;
  const count = repository.forks_count;
  return message(
    COLORS.comment,
    sender,
    `### 🍴 New fork\n${userLink(sender)} forked ${repoLink(repository)} to ${link(plain(forkee.full_name), forkee.html_url)}`,
    () => [],
    [...(count ? [plural(count, "fork")] : []), time(forkee.created_at)].join(" · ")
  );
}