/**
 * V0Service talks to the Canvas server's v0 bridge (`/v0/*`, see
 * scripts/v0-web-bridge.mjs) rather than to api.v0.dev: the bridge holds the
 * v0 API key and calls v0's SDK on the server, because api.v0.dev allows no
 * browser origins and the key must never reach the page.
 *
 * The bridge is same-origin with the app, so the session key the page already
 * holds for the agent-server is the one it presents, as the MARS bridge does.
 */
import { getMarsBridgeHeaders } from "#/api/mars/mars-web-bridge";

const RPC_PREFIX = "/v0/rpc/";
export const V0_WEB_HEALTH_PATH = "/v0/health";
const PROBE_TIMEOUT_MS = 1_500;
/** How often a pending v0 turn is polled. */
const DEFAULT_POLL_INTERVAL_MS = 2_000;
/** A v0 turn can take a few minutes; past this the page stops waiting. */
const DEFAULT_POLL_TIMEOUT_MS = 600_000;

export type V0KeySource = "env" | "stored" | null;

export interface V0StoreInfo {
  kind: string;
  label: string;
  host?: string;
}

/** What the bridge knows about the connection; never the key itself. */
export interface V0Status {
  connected: boolean;
  source: V0KeySource;
  authRequired: boolean;
  store: V0StoreInfo;
}

export interface V0ConnectionState {
  connected: boolean;
  source: V0KeySource;
}

export interface V0ChatSummary {
  id: string;
  title: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** A turn that was accepted: the chat it runs in and the message to poll. */
export interface V0ChatHandle {
  chatId: string;
  messageId: string;
}

export interface V0Message {
  id: string;
  role: string;
  content: string;
  /** Set once v0 is done with the turn; null while it is still running. */
  finishReason: string | null;
  /** Whether the turn's files are ready to read; null when not reported. */
  filesStatus: string | null;
  updatedAt: string | null;
}

export interface V0ChatFile {
  path: string;
  content: string;
  encoding: "utf8" | "base64";
}

export type V0ErrorCode =
  | "unauthorized"
  | "not_connected"
  | "invalid_request"
  | "too_large"
  | "upstream"
  | "unavailable"
  | "aborted"
  | "timeout"
  | "forbidden";

export class V0ServiceError extends Error {
  readonly status: number;
  readonly code: V0ErrorCode | string;

  constructor(message: string, status: number, code: V0ErrorCode | string) {
    super(message);
    this.name = "V0ServiceError";
    this.status = status;
    this.code = code;
  }
}

interface RpcEnvelope<T> {
  result?: T;
  error?: { message?: string; status?: number; code?: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

async function rpc<T>(
  method: string,
  args: unknown[] = [],
  fetchImpl: typeof fetch = (...params) => fetch(...params),
): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(`${RPC_PREFIX}${method}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getMarsBridgeHeaders(),
      },
      body: JSON.stringify({ args }),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new V0ServiceError(
      `Could not reach the v0 bridge: ${reason}`,
      0,
      "unavailable",
    );
  }
  let envelope: RpcEnvelope<T> = {};
  let parsed = true;
  try {
    envelope = (await response.json()) as RpcEnvelope<T>;
  } catch {
    // A non-JSON body (an HTML fallback page) is not the bridge.
    parsed = false;
  }
  if (!response.ok || !parsed) {
    if (!parsed && response.ok) {
      throw new V0ServiceError(
        "The v0 bridge is not running on this server.",
        response.status,
        "unavailable",
      );
    }
    throw new V0ServiceError(
      envelope.error?.message ?? `${response.status} ${response.statusText}`,
      envelope.error?.status ?? response.status,
      envelope.error?.code ?? "upstream",
    );
  }
  return envelope.result as T;
}

function toChatSummary(raw: unknown): V0ChatSummary | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id);
  if (!id) return null;
  return {
    id,
    title: text(raw.title),
    createdAt: text(raw.createdAt),
    updatedAt: text(raw.updatedAt),
  };
}

function toMessage(raw: unknown): V0Message {
  const record = isRecord(raw) ? raw : {};
  return {
    id: text(record.id) ?? "",
    role: text(record.role) ?? "assistant",
    content: typeof record.content === "string" ? record.content : "",
    finishReason: text(record.finishReason),
    filesStatus: text(record.filesStatus),
    updatedAt: text(record.updatedAt),
  };
}

function toFile(raw: unknown): V0ChatFile | null {
  if (!isRecord(raw)) return null;
  const path = text(raw.path);
  if (!path || typeof raw.content !== "string") return null;
  return {
    path,
    content: raw.content,
    encoding: raw.encoding === "base64" ? "base64" : "utf8",
  };
}

/** A turn is done when v0 finished it and its files are no longer pending. */
export function isV0MessageSettled(message: V0Message): boolean {
  return message.finishReason !== null && message.filesStatus !== "pending";
}

/** Whether the server this page came from hosts the v0 bridge. */
export async function probeV0WebBridge(
  baseUrl = "",
  fetchImpl: typeof fetch = (...params) => fetch(...params),
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl}${V0_WEB_HEALTH_PATH}`, {
      signal: controller.signal,
    });
    if (!response.ok) return false;
    // A static server answers every path with index.html; only the bridge
    // says `{ ok: true }`.
    const body = (await response.json()) as { ok?: unknown };
    return isRecord(body) && body.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export interface WaitForV0MessageOptions {
  chatId: string;
  messageId: string;
  /** Hears every poll, so the page can show v0's progress as it happens. */
  onUpdate?: (message: V0Message) => void;
  /** Stops waiting: the caller pressed Stop, or left the page. */
  signal?: AbortSignal;
  intervalMs?: number;
  timeoutMs?: number;
}

class V0Service {
  static async getStatus(): Promise<V0Status> {
    return rpc<V0Status>("getStatus");
  }

  /** Validate the key against v0 and keep it on the server. */
  static async connect(apiKey: string): Promise<V0ConnectionState> {
    return rpc<V0ConnectionState>("connect", [{ apiKey }]);
  }

  static async disconnect(): Promise<V0ConnectionState> {
    return rpc<V0ConnectionState>("disconnect");
  }

  static async listChats(limit = 20): Promise<V0ChatSummary[]> {
    const result = await rpc<{ chats?: unknown[] }>("listChats", [{ limit }]);
    return (result?.chats ?? [])
      .map(toChatSummary)
      .filter((chat): chat is V0ChatSummary => chat !== null);
  }

  static async createChat(input: {
    message: string;
    title?: string;
  }): Promise<V0ChatHandle> {
    return rpc<V0ChatHandle>("createChat", [input]);
  }

  static async sendMessage(
    chatId: string,
    message: string,
  ): Promise<V0ChatHandle> {
    return rpc<V0ChatHandle>("sendMessage", [{ chatId, message }]);
  }

  static async getMessage(
    chatId: string,
    messageId: string,
  ): Promise<V0Message> {
    const result = await rpc<{ message?: unknown }>("getMessage", [
      { chatId, messageId },
    ]);
    return toMessage(result?.message);
  }

  static async stopMessage(chatId: string, messageId: string): Promise<void> {
    await rpc("stopMessage", [{ chatId, messageId }]);
  }

  static async getFiles(chatId: string): Promise<V0ChatFile[]> {
    const result = await rpc<{ files?: unknown[] }>("getFiles", [{ chatId }]);
    return (result?.files ?? [])
      .map(toFile)
      .filter((file): file is V0ChatFile => file !== null);
  }

  /**
   * Poll a turn until it settles, reporting each state through `onUpdate`.
   * Throws `aborted` when the signal fires and `timeout` when v0 is still
   * working after the deadline.
   */
  static async waitForMessage(
    options: WaitForV0MessageOptions,
  ): Promise<V0Message> {
    const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    const { chatId, messageId } = options;
    const assertLive = () => {
      if (options.signal?.aborted) {
        throw new V0ServiceError("Stopped waiting for v0.", 0, "aborted");
      }
    };

    let current = await this.getMessage(chatId, messageId);
    options.onUpdate?.(current);
    while (!isV0MessageSettled(current)) {
      assertLive();
      if (Date.now() >= deadline) {
        throw new V0ServiceError(
          "v0 is still working on this chat. Check it on v0.app.",
          0,
          "timeout",
        );
      }
      await sleep(intervalMs);
      assertLive();
      current = await this.getMessage(chatId, messageId);
      options.onUpdate?.(current);
    }
    return current;
  }
}

export default V0Service;
