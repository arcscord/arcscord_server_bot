import type { V2Message } from "./render";
import { LIMITS, link, TRUSTED_URL } from "./render";

/** Reference to its URL, or null if GitHub does not know it. */
export type References = Map<string, string | null>;

type Node = { type: number; content?: string; components?: Node[]; items?: { components: Node[] }[] };

const MAX_REFERENCES = 30;
/** Code blocks, code, links and URLs are matched first to be left untouched. Titles have a backslash before `#` and `@`. */
const PATTERN = new RegExp([
  "```[\\s\\S]*?(?:```|$)",
  "`[^`\\n]+`",
  "\\[(?:\\\\.|[^\\]\\\\\\n]){0,600}\\]\\([^)\\s]*\\)",
  "https?:\\S+",
  "(?<![\\w/@#&.\\\\-])((?:[\\w.-]{1,100}/[\\w.-]{1,100})?\\\\?#\\d{1,10}(?!\\w)|\\\\?@[a-z\\d][a-z\\d-]{0,38}(?![\\w/-]))",
].join("|"), "gi");

function texts(nodes: Node[]): Node[] {
  return nodes.flatMap(node => [
    ...(node.content ? [node] : []),
    ...texts(node.components ?? []),
    ...texts((node.items ?? []).flatMap(item => item.components)),
  ]);
}

/** Lists the `#1`, `owner/repo#1` and `@user` displayed by a message. */
export function findReferences(message: V2Message): string[] {
  const found = texts(message.components as unknown as Node[])
    .flatMap(node => [...(node.content ?? "").matchAll(PATTERN)])
    .flatMap(([, reference]) => reference ? [reference.replace("\\", "")] : []);
  return [...new Set(found)].slice(0, MAX_REFERENCES);
}

/** Turns the known references into links, as long as the message has room for them. */
export function linkReferences(message: V2Message, references: References): V2Message {
  const result = structuredClone(message);
  const nodes = texts(result.components as unknown as Node[]);
  let left = LIMITS.text - nodes.reduce((total, node) => total + (node.content?.length ?? 0), 0);
  for (const node of nodes) {
    node.content = node.content?.replace(PATTERN, (match: string, reference?: string) => {
      const url = reference && references.get(reference.replace("\\", ""));
      const linked = url ? link(match, url) : match;
      if (linked.length - match.length > left) {
        return match;
      }
      left -= linked.length - match.length;
      return linked;
    });
  }
  return result;
}

/** GitHub renders one paragraph per reference, with a link only if it exists. */
export function parseReferences(references: string[], html: string): References {
  const paragraphs = html.match(/<p[ >][\s\S]*?<\/p>/g) ?? [];
  if (paragraphs.length !== references.length) {
    throw new Error("Unexpected response from the GitHub markdown API");
  }
  return new Map(references.map((reference, index) => {
    const anchor = /<a [^>]*class="(?:issue-link|user-mention)[ "][^>]*>/.exec(paragraphs[index])?.[0] ?? "";
    const url = / href="([^"]+)"/.exec(anchor)?.[1].replace(/&amp;/g, "&");
    return [reference, url && TRUSTED_URL.test(url) ? url : null];
  }));
}