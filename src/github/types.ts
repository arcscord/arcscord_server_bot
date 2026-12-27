/** The parts of GitHub webhook payloads that are used, everything else is dropped before storage. */
export type User = { login: string; html_url: string; avatar_url: string; type?: string };
export type Repository = {
  name: string; full_name: string; html_url: string; private?: boolean; default_branch?: string;
  stargazers_count?: number; forks_count?: number;
};
type Base = { action?: string; repository: Repository; sender: User };

export type PushEvent = Base & {
  ref: string;
  after?: string;
  deleted?: boolean;
  compare: string;
  commits: { id: string; message: string; url: string; timestamp: string }[];
};
export type PullRequestEvent = Base & {
  pull_request: {
    number: number; title: string; body: string | null; html_url: string; state: string; draft?: boolean; merged: boolean;
    additions: number; deletions: number; changed_files: number; commits: number;
    created_at: string; updated_at?: string; merged_at: string | null; closed_at?: string | null;
    head: { ref: string; sha?: string }; base: { ref: string }; user?: User;
  };
};
export type ReleaseEvent = Base & {
  release: { tag_name: string; html_url: string; body: string | null; prerelease: boolean; published_at: string };
};
export type IssuesEvent = Base & {
  issue: {
    number: number; title: string; body: string | null; html_url: string;
    created_at: string; updated_at?: string; labels: { name: string }[];
  };
};
export type IssueCommentEvent = Base & {
  issue: { number: number; title: string; html_url: string; pull_request?: unknown };
  comment: { body: string; html_url: string; created_at: string };
};
export type ReviewComment = { path: string; line: number | null; body: string; html_url: string };
export type ReviewEvent = Base & {
  pull_request: { number: number; title: string; html_url: string };
  review: { id?: number; state: string; body: string | null; html_url: string; submitted_at: string };
};
export type StarEvent = Base & { starred_at: string | null };
export type ForkEvent = Base & { forkee: { full_name: string; html_url: string; created_at: string } };
export type WorkflowRunEvent = Base & {
  workflow_run: {
    id: number; workflow_id: number; run_attempt: number; name: string; event: string;
    head_sha: string; status: string; conclusion: string | null; html_url: string;
  };
};
/** State of a workflow for a commit. `conclusion` is null while it runs. */
export type Workflow = { name: string; conclusion: string | null; html_url: string };