/* eslint-disable camelcase -- GitHub API field names */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { References } from "./references";
import type { PullRequestEvent, PushEvent, Workflow, WorkflowRunEvent } from "./types";

export type Card = { key: string; repo: string; sha: string; messageId: string; rendered: string }
  & ({ kind: "push"; event: PushEvent } | { kind: "pull_request"; event: PullRequestEvent });

// The Vite version of vitest 1 does not know this module, so it cannot be imported in tests
const sqlite = process.getBuiltinModule("node:sqlite");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export class Store {

  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.db = new sqlite.DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS cards (
        key TEXT PRIMARY KEY, kind TEXT NOT NULL, repo TEXT NOT NULL, sha TEXT NOT NULL,
        message_id TEXT NOT NULL, event TEXT NOT NULL, rendered TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS cards_commit ON cards (repo, sha);
      CREATE TABLE IF NOT EXISTS workflows (
        repo TEXT NOT NULL, sha TEXT NOT NULL, workflow TEXT NOT NULL, run_id INTEGER NOT NULL, attempt INTEGER NOT NULL,
        name TEXT NOT NULL, conclusion TEXT, url TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (repo, sha, workflow)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS refs (
        repo TEXT NOT NULL, reference TEXT NOT NULL, url TEXT, at INTEGER NOT NULL, PRIMARY KEY (repo, reference)
      ) STRICT;
    `);
  }

  /** @returns false if the delivery was already received */
  addDelivery(id: string): boolean {
    this.db.prepare("DELETE FROM deliveries WHERE at < ?").run(Date.now() - 7 * DAY);
    return this.db.prepare("INSERT OR IGNORE INTO deliveries VALUES (?, ?)").run(id, Date.now()).changes === 1;
  }

  /** Lets GitHub redeliver an event that failed. */
  removeDelivery(id: string): void {
    this.db.prepare("DELETE FROM deliveries WHERE id = ?").run(id);
  }

  card(key: string): Card | undefined {
    return this.cards("key = ?", key)[0];
  }

  cardsOfCommit(repo: string, sha: string): Card[] {
    return this.cards("repo = ? AND sha = ?", repo, sha);
  }

  saveCard(card: Card): void {
    this.db.prepare("INSERT OR REPLACE INTO cards VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(card.key, card.kind, card.repo, card.sha, card.messageId, JSON.stringify(card.event), card.rendered);
  }

  /** Events can arrive out of order: an older run, or an older state of the same run, never wins. */
  saveWorkflow(repo: string, run: WorkflowRunEvent["workflow_run"]): void {
    this.db.prepare("DELETE FROM workflows WHERE at < ?").run(Date.now() - 30 * DAY);
    this.db.prepare(`
      INSERT INTO workflows VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET run_id = excluded.run_id, attempt = excluded.attempt, name = excluded.name,
        conclusion = excluded.conclusion, url = excluded.url, at = excluded.at
      WHERE (excluded.run_id, excluded.attempt) > (run_id, attempt)
        OR ((excluded.run_id, excluded.attempt) = (run_id, attempt) AND conclusion IS NULL)
    `).run(repo, run.head_sha, `${run.workflow_id}:${run.event}`, run.id, run.run_attempt, run.name, run.conclusion, run.html_url, Date.now());
  }

  workflows(repo: string, sha: string): Workflow[] {
    return this.db.prepare("SELECT name, conclusion, url AS html_url FROM workflows WHERE repo = ? AND sha = ? ORDER BY name")
      .all(repo, sha) as unknown as Workflow[];
  }

  saveReferences(repo: string, references: References): void {
    // An unknown reference can exist later
    this.db.prepare("DELETE FROM refs WHERE at < ? OR (url IS NULL AND at < ?)").run(Date.now() - 30 * DAY, Date.now() - HOUR);
    for (const [reference, url] of references) {
      this.db.prepare("INSERT OR REPLACE INTO refs VALUES (?, ?, ?, ?)").run(repo, reference, url, Date.now());
    }
  }

  references(repo: string, references: string[]): References {
    const find = this.db.prepare("SELECT url FROM refs WHERE repo = ? AND reference = ? AND (url IS NOT NULL OR at > ?)");
    return new Map(references.flatMap((reference) => {
      const row = find.get(repo, reference, Date.now() - HOUR);
      return row ? [[reference, row.url as string | null]] : [];
    }));
  }

  close(): void {
    this.db.close();
  }

  private cards(where: string, ...values: string[]): Card[] {
    return this.db.prepare(`SELECT key, kind, repo, sha, message_id AS messageId, event, rendered FROM cards WHERE ${where}`)
      .all(...values)
      .map(row => ({ ...row, event: JSON.parse(String(row.event)) as unknown }) as unknown as Card);
  }

}