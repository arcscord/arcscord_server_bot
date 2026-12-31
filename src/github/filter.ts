/* eslint-disable camelcase -- GitHub event names */
/** Any event or action missing here is ignored. */
const LOGGED: Record<string, string[] | undefined> = {
  pull_request: ["opened", "closed", "reopened", "ready_for_review", "converted_to_draft", "edited", "synchronize"],
  issues: ["opened", "closed", "reopened"],
  issue_comment: ["created"],
  pull_request_review: ["submitted"],
  release: ["published"],
  // Not "deleted": a removed star is not worth a message
  star: ["created"],
  // Never creates a message: only edits the cards of the same commit
  workflow_run: ["requested", "in_progress", "completed"],
};
const COMMENTS = ["issue_comment", "pull_request_review"];
/** Other triggers (schedule, manual...) say nothing about the commit itself. */
const CI_TRIGGERS = ["push", "pull_request"];

type Payload = {
  action?: string;
  ref?: string;
  deleted?: boolean;
  commits?: unknown[];
  repository?: { private?: boolean };
  sender?: { type?: string };
  comment?: { body?: string | null };
  review?: { body?: string | null };
  workflow_run?: { event?: string };
};

export function shouldHandle(name: string, payload: Payload): boolean {
  // An organization webhook also sends the events of private repositories
  if (!payload.repository || payload.repository.private || !payload.sender) {
    return false;
  }
  if (name === "push") {
    // Every branch, but not tags: releases already have their own message
    return Boolean(payload.ref?.startsWith("refs/heads/") && !payload.deleted && payload.commits?.length);
  }
  // The only event without an action
  if (name === "fork") {
    return true;
  }
  if (!LOGGED[name]?.includes(payload.action ?? "")) {
    return false;
  }
  if (name === "workflow_run") {
    return CI_TRIGGERS.includes(payload.workflow_run?.event ?? "");
  }
  if (COMMENTS.includes(name)) {
    // Codex, CodeQL, dependabot and github-actions are all bots. "@codex review" is a command, not a discussion
    return payload.sender.type !== "Bot" && !/^\s*@codex\b/i.test(payload.comment?.body ?? payload.review?.body ?? "");
  }
  return true;
}