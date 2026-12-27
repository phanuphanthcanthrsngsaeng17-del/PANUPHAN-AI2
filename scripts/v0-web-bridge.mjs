/**
 * v0 for the web build: the v0 Platform API behind the server that already
 * fronts the app (`scripts/ingress.mjs`, `scripts/static-server.mjs`), the
 * same way `scripts/mars-web-bridge.mjs` hosts the MARS bridge.
 *
 * api.v0.dev sends no CORS headers, and the API key must never reach the
 * page. So the browser calls this same-origin bridge instead, and the server
 * holds the key: `V0_API_KEY` from the environment when set, else the key the
 * user saved through `connect`, kept in the Canvas secret store (keychain,
 * encrypted file under the Canvas state directory, or memory).
 *
 *   GET  /v0/health          — lets the renderer detect this bridge
 *   POST /v0/rpc/<method>    — the allow-listed methods in RPC_METHODS, as
 *                              `{ args: [...] }`, answered `{ result }` or
 *                              `{ error: { message, status, code } }`
 *
 * Trust model matches the MARS bridge: cross-origin requests are refused
 * outright, a loopback bind without a key is open to local callers only, and
 * any other bind wants the session key (`X-Session-API-Key`, or `V0_WEB_KEY`,
 * which the browser sends just as it does to the agent-server) or the
 * HttpOnly cookie a keyed request earns.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";

import {
  DEFAULT_BIND_HOST,
  isCrossOriginHttpRequest,
  isForeignLoopbackRequest,
  isLoopbackBind,
} from "./bind-host.mjs";
import { readRequestBody } from "./http-body.mjs";
import { resolveMarsStateDir } from "./mars-web-bridge.mjs";
import { describeSecretStore, openSecretStore } from "./mars-secret-store.mjs";

export const V0_WEB_PREFIX = "/v0";
/** The environment variable that seeds the key, when a deployment sets it. */
export const V0_API_KEY_ENV = "V0_API_KEY";

const HEALTH_PATH = `${V0_WEB_PREFIX}/health`;
const RPC_PREFIX = `${V0_WEB_PREFIX}/rpc/`;
/** The session key on HTTP requests; same header the agent-server takes. */
const AUTH_HEADER = "x-session-api-key";
/** Issued to a request that presented the key; carries auth to later calls. */
const AUTH_COOKIE = "v0_web_auth";
/** Domain separator for the cookie value derived from the session key. */
const AUTH_COOKIE_CONTEXT = "v0-web-cookie/v1";
/** Under the Canvas state directory: the saved v0 API key. */
const STATE_SUBDIR = "v0";
/** The secret store account the key lives under. */
const KEY_ACCOUNT = "apiKey";
const RPC_BODY_LIMIT_BYTES = 64 * 1024;
/** A prompt or follow-up longer than this is refused before calling v0. */
const MAX_MESSAGE_CHARS = 8_000;
const MAX_TITLE_CHARS = 120;
const MAX_CHAT_ID_CHARS = 128;
const MAX_FILES_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 500;

/**
 * Bridge methods a browser may call — an explicit allow-list, so nothing the
 * v0 SDK holds is reachable until it is listed here on purpose.
 */
export const RPC_METHODS = new Set([
  "getStatus",
  "connect",
  "disconnect",
  "listChats",
  "createChat",
  "sendMessage",
  "getMessage",
  "stopMessage",
  "getFiles",
]);

/** A failure the bridge answers with its own status and machine code. */
export class V0BridgeError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   * @param {string} code
   */
  constructor(message, status, code) {
    super(message);
    this.name = "V0BridgeError";
    this.status = status;
    this.code = code;
  }
}

/** The session key `/v0/*` requires, or null when none is configured. */
export function resolveV0WebKey({
  env = process.env,
  sessionApiKey = null,
} = {}) {
  const explicit = env.V0_WEB_KEY?.trim();
  if (explicit) return explicit;
  const own = typeof sessionApiKey === "string" ? sessionApiKey.trim() : "";
  return own || null;
}

/** The cookie value a request earns by presenting the key. */
export function deriveV0AuthCookieValue(key) {
  return createHmac("sha256", key).update(AUTH_COOKIE_CONTEXT).digest("hex");
}

/**
 * Mount the bridge unless no key is available on a non-loopback bind, where
 * every request would be unauthenticated.
 */
export function mountV0WebBridge({
  env = process.env,
  host = DEFAULT_BIND_HOST,
  sessionApiKey = null,
  log = (message) => console.warn(`[v0-web] ${message}`),
} = {}) {
  const key = resolveV0WebKey({ env, sessionApiKey });
  if (!key && !isLoopbackBind(host)) {
    log(
      `no key and bind host ${host} is not loopback; not mounting /v0/* (set V0_WEB_KEY or --session-api-key).`,
    );
    return null;
  }
  const stateDir = resolveMarsStateDir(env);
  const dir = stateDir ? path.join(stateDir, STATE_SUBDIR) : null;
  const store = openSecretStore({ env, dir });
  return createV0WebBridge({ env, host, key, store });
}

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function writeJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readJsonBody(req, limit) {
  const body = await readRequestBody(req, limit);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new V0BridgeError(
      "request body is not valid JSON",
      400,
      "invalid_request",
    );
  }
}

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One trimmed string argument, or a 400 naming what was wrong. */
function readText(value, name, maxChars, { required = true } = {}) {
  if (value === undefined || value === null) {
    if (!required) return null;
    throw new V0BridgeError(`${name} is required`, 400, "invalid_request");
  }
  if (typeof value !== "string") {
    throw new V0BridgeError(`${name} must be a string`, 400, "invalid_request");
  }
  const trimmed = value.trim();
  if (required && !trimmed) {
    throw new V0BridgeError(`${name} is required`, 400, "invalid_request");
  }
  if (trimmed.length > maxChars) {
    throw new V0BridgeError(
      `${name} is longer than ${maxChars} characters`,
      400,
      "invalid_request",
    );
  }
  return trimmed;
}

/**
 * A v0 API key: printable, single-line, bounded. Rejecting control characters
 * keeps a pasted key from smuggling anything into the Authorization header.
 */
function readApiKey(value) {
  const key = readText(value, "apiKey", 512);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw new V0BridgeError(
      "apiKey contains invalid characters",
      400,
      "invalid_request",
    );
  }
  return key;
}

function responseStatus(result) {
  const status = result?.response?.status;
  return typeof status === "number" ? status : null;
}

/**
 * The SDK answers `{ data }` or `{ error }`; turn an error into a bridge
 * error that keeps v0's message and status, so the client can tell a bad key
 * (401) from an unavailable API.
 */
function unwrap(result, what) {
  if (isRecord(result) && result.error) {
    const message =
      typeof result.error.message === "string" && result.error.message
        ? result.error.message
        : "unknown error";
    const status = responseStatus(result);
    // Without a response (a network failure inside the SDK) only the message
    // can say the key was refused.
    const unauthorized =
      status === 401 ||
      status === 403 ||
      (status === null && /unauthori[sz]ed|invalid.*(api )?key/i.test(message));
    throw new V0BridgeError(
      `v0 API rejected ${what}: ${message}`,
      unauthorized ? 401 : 502,
      unauthorized ? "unauthorized" : "upstream",
    );
  }
  return result?.data ?? null;
}

function isoDate(value) {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" && value ? value : null;
}

function text(value) {
  return typeof value === "string" && value ? value : null;
}

function normalizeMessage(raw) {
  const record = isRecord(raw) ? raw : {};
  return {
    id: text(record.id) ?? "",
    role: text(record.role) ?? "assistant",
    content: typeof record.content === "string" ? record.content : "",
    finishReason: text(record.finishReason),
    filesStatus: text(record.filesStatus),
    updatedAt: isoDate(record.updatedAt),
  };
}

function normalizeChat(raw) {
  const record = isRecord(raw) ? raw : {};
  return {
    id: text(record.id) ?? "",
    title: text(record.title),
    createdAt: isoDate(record.createdAt),
    updatedAt: isoDate(record.updatedAt),
  };
}

function normalizeFiles(raw) {
  const list = Array.isArray(raw?.files) ? raw.files : [];
  if (list.length > MAX_FILES) {
    throw new V0BridgeError(
      `v0 returned ${list.length} files; only ${MAX_FILES} are supported`,
      413,
      "too_large",
    );
  }
  let total = 0;
  const files = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const filePath = text(entry.path);
    if (!filePath) continue;
    const encoding = entry.encoding === "base64" ? "base64" : "utf8";
    const content = typeof entry.content === "string" ? entry.content : "";
    total += content.length;
    if (total > MAX_FILES_BYTES) {
      throw new V0BridgeError(
        "the chat's files are too large to import",
        413,
        "too_large",
      );
    }
    files.push({ path: filePath, content, encoding });
  }
  return files;
}

/** The real v0 SDK, loaded on first use so a host without it still starts. */
let sdkPromise = null;
function loadSdk() {
  sdkPromise ??= import("v0");
  return sdkPromise;
}

async function defaultCreateClient(apiKey) {
  const sdk = await loadSdk();
  return sdk.createV0Client({ auth: apiKey });
}

/**
 * @param {object} [options]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {string} [options.host] The server's bind host; loopback gets the Host check
 * @param {string | null} [options.key] Session key every request must present; null = open (loopback only)
 * @param {{ read(account: string): string | null, write(account: string, value: string): void, remove(account: string): void, kind: string, label: string }} [options.store]
 * @param {(apiKey: string) => Promise<unknown> | unknown} [options.createClient]
 */
export function createV0WebBridge({
  env = process.env,
  host = DEFAULT_BIND_HOST,
  key = null,
  store = null,
  createClient = defaultCreateClient,
} = {}) {
  const secrets = store ?? openSecretStore({ env, dir: null });
  const envKey = env[V0_API_KEY_ENV]?.trim() || null;
  /** Cookie value handed to requests that presented the key. */
  const cookieToken = key
    ? deriveV0AuthCookieValue(key)
    : randomBytes(32).toString("hex");

  const currentKey = () =>
    envKey ?? (secrets.read(KEY_ACCOUNT)?.trim() || null);
  const source = () =>
    envKey ? "env" : secrets.read(KEY_ACCOUNT)?.trim() ? "stored" : null;

  /** The SDK client for the saved key; refuses when no key is connected. */
  async function client() {
    const apiKey = currentKey();
    if (!apiKey) {
      throw new V0BridgeError(
        "Connect a v0 API key first.",
        400,
        "not_connected",
      );
    }
    return createClient(apiKey);
  }

  const handlers = {
    async getStatus() {
      const current = source();
      return {
        connected: current !== null,
        source: current,
        authRequired: key !== null,
        store: describeSecretStore(secrets),
      };
    },

    async connect(params) {
      const apiKey = readApiKey(params.apiKey);
      const candidate = await createClient(apiKey);
      // Only keep a key v0 accepts.
      unwrap(await candidate.chats.list({ limit: 1 }), "the API key");
      secrets.write(KEY_ACCOUNT, apiKey);
      return { connected: true, source: source() };
    },

    async disconnect() {
      secrets.remove(KEY_ACCOUNT);
      return { connected: envKey !== null, source: source() };
    },

    async listChats(params) {
      const rawLimit = params.limit;
      const limit =
        typeof rawLimit === "number" && Number.isFinite(rawLimit)
          ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50)
          : 20;
      const data = unwrap(
        await (await client()).chats.list({ limit }),
        "the chat list",
      );
      const chats = Array.isArray(data?.chats)
        ? data.chats.map(normalizeChat)
        : [];
      return { chats, cursor: text(data?.cursor) };
    },

    async createChat(params) {
      const message = readText(params.message, "message", MAX_MESSAGE_CHARS);
      const title = readText(params.title, "title", MAX_TITLE_CHARS, {
        required: false,
      });
      const data = unwrap(
        await (
          await client()
        ).chats.createAsync({
          message,
          ...(title ? { title } : {}),
        }),
        "the new chat",
      );
      const chatId = text(data?.chatId);
      const messageId = text(data?.messageId);
      if (!chatId || !messageId) {
        throw new V0BridgeError(
          "v0 did not return the new chat",
          502,
          "upstream",
        );
      }
      return { chatId, messageId };
    },

    async sendMessage(params) {
      const chatId = readText(params.chatId, "chatId", MAX_CHAT_ID_CHARS);
      const message = readText(params.message, "message", MAX_MESSAGE_CHARS);
      const data = unwrap(
        await (await client()).messages.sendAsync({ chatId, message }),
        "the follow-up",
      );
      const messageId = text(data?.messageId);
      if (!messageId) {
        throw new V0BridgeError(
          "v0 did not return the message",
          502,
          "upstream",
        );
      }
      return { chatId, messageId };
    },

    async getMessage(params) {
      const chatId = readText(params.chatId, "chatId", MAX_CHAT_ID_CHARS);
      const messageId = readText(
        params.messageId,
        "messageId",
        MAX_CHAT_ID_CHARS,
      );
      const data = unwrap(
        await (await client()).messages.get({ chatId, messageId }),
        "the message",
      );
      return { message: normalizeMessage(data) };
    },

    async stopMessage(params) {
      const chatId = readText(params.chatId, "chatId", MAX_CHAT_ID_CHARS);
      const messageId = readText(
        params.messageId,
        "messageId",
        MAX_CHAT_ID_CHARS,
      );
      unwrap(
        await (await client()).messages.stop({ chatId, messageId }),
        "the stop",
      );
      return { stopped: true };
    },

    async getFiles(params) {
      const chatId = readText(params.chatId, "chatId", MAX_CHAT_ID_CHARS);
      const data = unwrap(
        await (await client()).chats.getFiles({ chatId }),
        "the files",
      );
      return { files: normalizeFiles(data) };
    },
  };

  function authorize(req) {
    if (!key) return "ok";
    const presented = req.headers[AUTH_HEADER];
    if (typeof presented === "string" && safeEqual(presented, key)) {
      return "issue";
    }
    const cookie = readCookie(req, AUTH_COOKIE);
    if (cookie && safeEqual(cookie, cookieToken)) return "ok";
    return "deny";
  }

  function cookieHeader() {
    return `${AUTH_COOKIE}=${cookieToken}; HttpOnly; SameSite=Strict; Path=${V0_WEB_PREFIX}`;
  }

  async function handleRpc(req, res, method) {
    if (req.method !== "POST") {
      writeJson(res, 405, {
        error: { message: "use POST", status: 405, code: "invalid_request" },
      });
      return;
    }
    if (!RPC_METHODS.has(method)) {
      writeJson(res, 404, {
        error: {
          message: `unknown method ${method}`,
          status: 404,
          code: "invalid_request",
        },
      });
      return;
    }
    let params;
    try {
      const body = await readJsonBody(req, RPC_BODY_LIMIT_BYTES);
      const args = Array.isArray(body.args) ? body.args : [];
      if (!isRecord(args[0] ?? {})) {
        throw new V0BridgeError(
          "arguments must be objects",
          400,
          "invalid_request",
        );
      }
      params = args[0] ?? {};
    } catch (error) {
      const status = error instanceof V0BridgeError ? error.status : 400;
      const code =
        error instanceof V0BridgeError ? error.code : "invalid_request";
      writeJson(res, status, {
        error: { message: error?.message ?? String(error), status, code },
      });
      return;
    }
    try {
      const result = await handlers[method](params);
      writeJson(res, 200, { result });
    } catch (error) {
      const status = error instanceof V0BridgeError ? error.status : 502;
      const code = error instanceof V0BridgeError ? error.code : "upstream";
      writeJson(res, status, {
        error: {
          message: error?.message ?? String(error),
          status,
          code,
        },
      });
    }
  }

  return {
    /** The secret store holding the key, for the caller's tests. */
    store: secrets,

    /** @returns {boolean} true when the request was a v0 request and handled */
    handleHttp(req, res) {
      const url = req.url ?? "/";
      if (!url.startsWith(`${V0_WEB_PREFIX}/`)) return false;
      if (
        isCrossOriginHttpRequest(req) ||
        isForeignLoopbackRequest(req, host, { env })
      ) {
        writeJson(res, 403, {
          error: {
            message: "cross-origin request refused",
            status: 403,
            code: "forbidden",
          },
        });
        return true;
      }
      const pathOnly = url.split(/[?#]/)[0];
      if (pathOnly === HEALTH_PATH) {
        // Unauthenticated on purpose: it only says the bridge is here.
        writeJson(res, 200, { ok: true, authRequired: key !== null });
        return true;
      }
      const auth = authorize(req);
      if (auth === "deny") {
        writeJson(res, 401, {
          error: {
            message: "session key required",
            status: 401,
            code: "unauthorized",
          },
        });
        return true;
      }
      if (auth === "issue") res.setHeader("Set-Cookie", cookieHeader());
      if (pathOnly.startsWith(RPC_PREFIX)) {
        void handleRpc(req, res, pathOnly.slice(RPC_PREFIX.length));
        return true;
      }
      writeJson(res, 404, {
        error: { message: "not found", status: 404, code: "invalid_request" },
      });
      return true;
    },
  };
}
