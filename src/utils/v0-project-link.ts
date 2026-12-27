/**
 * A project's v0 chat lives in the project's own memory, as `v0.md`, so the
 * link is stored on the server with the rest of the project and the agent's
 * conversations can read where the app is being built.
 */
export const V0_LINK_MEMORY_FILE = "v0.md";

export interface ProjectV0Link {
  /** The v0 chat id, `chat_…`. */
  chatId: string;
  /** The chat's title, when v0 generated one. */
  title: string | null;
  /** The chat's address on v0.app. */
  url: string;
  updatedAt: string;
}

const JSON_BLOCK = /```json\s*\n([\s\S]*?)\n```/;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

export function v0ChatUrl(chatId: string): string {
  return `https://v0.app/chat/${encodeURIComponent(chatId)}`;
}

export function parseProjectV0Link(content: string): ProjectV0Link | null {
  const match = JSON_BLOCK.exec(content);
  if (!match) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const chatId = text(record.chatId);
  if (!chatId) return null;
  return {
    chatId,
    title: text(record.title),
    url: text(record.url) ?? v0ChatUrl(chatId),
    updatedAt: text(record.updatedAt) ?? "",
  };
}

export function serializeProjectV0Link(link: ProjectV0Link): string {
  return [
    "# v0",
    "",
    `This project's app is built with v0 in chat \`${link.chatId}\` (${link.url}).`,
    "",
    "```json",
    JSON.stringify(link, null, 2),
    "```",
    "",
  ].join("\n");
}
