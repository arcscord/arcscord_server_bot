/* eslint-disable camelcase -- GitHub API field names */
import type { References } from "./references";
import { findReferences, linkReferences } from "./references";
import type { V2Message } from "./render";
import { fork, issue, issueComment, pullRequest, push, release, review, star } from "./render";
import type { Card, Store } from "./store";
import type {
  ForkEvent, IssueCommentEvent, IssuesEvent, PullRequestEvent, PushEvent, ReleaseEvent, Repository, ReviewComment, ReviewEvent,
  StarEvent, User, WorkflowRunEvent
} from "./types";

export type HandlerOptions = {
  store: Store;
  /** @returns the id of the message */
  send: (message: V2Message) => Promise<string>;
  /** @returns false if the message no longer exists */
  edit: (messageId: string, message: V2Message) => Promise<boolean>;
  reviewComments: (event: ReviewEvent) => Promise<ReviewComment[]>;
  /** Empty if GitHub can't be reached: the references are then left as text. */
  resolveReferences: (repo: string, references: string[]) => Promise<References>;
};
type NewCard = Card extends infer T ? T extends Card ? Omit<T, "messageId" | "rendered"> : never : never;

/** These announce a pull request, the others only keep an existing card up to date. */
const CREATES_CARD = ["opened", "reopened", "ready_for_review", "closed"];

const pickUser = ({ login, html_url, avatar_url, type }: User): User => ({ login, html_url, avatar_url, type });
const pickRepository = ({ name, full_name, html_url }: Repository): Repository => ({ name, full_name, html_url });

function pickPush(event: PushEvent): PushEvent {
  return {
    ref: event.ref,
    compare: event.compare,
    commits: event.commits.map(({ id, message, url, timestamp }) => ({ id, message, url, timestamp })),
    repository: pickRepository(event.repository),
    sender: pickUser(event.sender),
  };
}

function pickPullRequest({ action, repository, sender, pull_request: pr }: PullRequestEvent): PullRequestEvent {
  const { number, title, body, html_url, state, draft, merged, additions, deletions, changed_files, commits } = pr;
  const { created_at, updated_at, merged_at, closed_at } = pr;
  return {
    action,
    repository: pickRepository(repository),
    sender: pickUser(sender),
    pull_request: {
      number, title, body, html_url, state, draft, merged, additions, deletions, changed_files, commits,
      created_at, updated_at, merged_at, closed_at,
      head: { ref: pr.head.ref, sha: pr.head.sha },
      base: { ref: pr.base.ref },
      user: pr.user && pickUser(pr.user),
    },
  };
}

/** Handles the events accepted by `shouldHandle`, which must be given one at a time. */
export function createHandler(
  { store, send, edit, reviewComments, resolveReferences }: HandlerOptions
): (name: string, payload: unknown) => Promise<void> {
  async function withLinks(repo: string, message: V2Message): Promise<V2Message> {
    const found = findReferences(message);
    const known = store.references(repo, found);
    const missing = found.filter(reference => !known.has(reference));
    if (missing.length) {
      const resolved = await resolveReferences(repo, missing);
      store.saveReferences(repo, resolved);
      resolved.forEach((url, reference) => known.set(reference, url));
    }
    return linkReferences(message, known);
  }

  async function publish(card: NewCard, previous?: Card): Promise<void> {
    const ci = store.workflows(card.repo, card.sha);
    const message = await withLinks(card.repo, card.kind === "push" ? push(card.event, ci) : pullRequest(card.event, ci));
    const rendered = JSON.stringify(message);
    let messageId = previous?.messageId;
    if (!messageId || (previous?.rendered !== rendered && !await edit(messageId, message))) {
      messageId = await send(message);
    }
    store.saveCard({ ...card, messageId, rendered });
  }

  async function onPullRequest(event: PullRequestEvent): Promise<void> {
    const { full_name: repo } = event.repository;
    const key = `pr:${repo}#${event.pull_request.number}`;
    const previous = store.card(key);
    if (!previous && !CREATES_CARD.includes(event.action ?? "")) {
      return;
    }
    const lastUpdate = previous?.kind === "pull_request" ? previous.event.pull_request.updated_at : undefined;
    if (lastUpdate && Date.parse(event.pull_request.updated_at ?? "") < Date.parse(lastUpdate)) {
      return;
    }
    await publish({ key, kind: "pull_request", repo, sha: event.pull_request.head.sha ?? "", event: pickPullRequest(event) }, previous);
  }

  return async(name, payload) => {
    const { full_name: repo } = (payload as { repository: Repository }).repository;
    switch (name) {
      case "push": {
        const event = payload as PushEvent;
        const sha = event.after ?? event.commits[event.commits.length - 1].id;
        // The same commit can be pushed to several branches
        const key = `push:${repo}@${sha}:${event.ref}`;
        return publish({ key, kind: "push", repo, sha, event: pickPush(event) }, store.card(key));
      }
      case "pull_request":
        return onPullRequest(payload as PullRequestEvent);
      case "workflow_run": {
        const { workflow_run: run } = payload as WorkflowRunEvent;
        store.saveWorkflow(repo, run);
        for (const card of store.cardsOfCommit(repo, run.head_sha)) {
        // eslint-disable-next-line no-await-in-loop -- one edit at a time
          await publish(card, card);
        }
        return;
      }
      case "release":
        await send(await withLinks(repo, release(payload as ReleaseEvent)));
        return;
      case "star":
        await send(star(payload as StarEvent));
        return;
      case "fork":
        await send(fork(payload as ForkEvent));
        return;
      case "issues":
        await send(await withLinks(repo, issue(payload as IssuesEvent)));
        return;
      case "issue_comment":
        await send(await withLinks(repo, issueComment(payload as IssueCommentEvent)));
        return;
      case "pull_request_review": {
        const event = payload as ReviewEvent;
        await send(await withLinks(repo, review(event, await reviewComments(event))));
        return;
      }
    }
  };
}