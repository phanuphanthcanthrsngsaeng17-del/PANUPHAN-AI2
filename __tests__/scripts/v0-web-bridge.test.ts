// @vitest-environment node
import { createServer, type Server } from "node:http";
import net from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { server as mswServer } from "#/mocks/node";

import {
  createV0WebBridge,
  mountV0WebBridge,
} from "../../scripts/v0-web-bridge.mjs";

// The bridge answers its own `/v0/*` routes; MSW's mock handlers for them
// (which mock mode uses) must not answer these requests instead.
beforeAll(() => mswServer.close());
afterAll(() => mswServer.listen({ onUnhandledFrame: "bypass" }));

const API_KEY = "v0_test_key_that_must_not_leak";

function memoryStore() {
  const values = new Map<string, string>();
  return {
    kind: "memory",
    label: "memory",
    isPersistent: false,
    read: (account: string) => values.get(account) ?? null,
    write: (account: string, value: string) => {
      values.set(account, value);
    },
    remove: (account: string) => {
      values.delete(account);
    },
  };
}

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    chats: {
      list: vi.fn(async () => ({ data: { chats: [], cursor: null } })),
      createAsync: vi.fn(async ({ message }: { message: string }) => ({
        data: { chatId: "chat_1", messageId: "msg_1", message },
      })),
      getFiles: vi.fn(async () => ({
        data: {
          files: [
            { path: "index.html", content: "<h1>hi</h1>", encoding: "utf8" },
          ],
        },
      })),
    },
    messages: {
      sendAsync: vi.fn(async () => ({ data: { messageId: "msg_2" } })),
      get: vi.fn(async ({ messageId }: { messageId: string }) => ({
        data: {
          id: messageId,
          role: "assistant",
          content: "Ready.",
          finishReason: "stop",
          filesStatus: "ready",
          updatedAt: new Date("2026-12-27T00:00:00.000Z"),
        },
      })),
      stop: vi.fn(async () => ({ data: {} })),
    },
    ...overrides,
  };
}

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

function listen(server: Server): Promise<string> {
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

async function startBridge(
  options: Parameters<typeof createV0WebBridge>[0] = {},
) {
  const bridge = createV0WebBridge({
    env: {},
    store: memoryStore(),
    createClient: () => fakeClient(),
    ...options,
  });
  const server = createServer((req, res) => {
    if (bridge.handleHttp(req, res)) return;
    res.writeHead(404).end();
  });
  const origin = await listen(server);
  const rpc = async <T = unknown>(
    method: string,
    args: unknown[] = [],
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(`${origin}/v0/rpc/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ args }),
    });
    return {
      status: response.status,
      body: (await response.json()) as {
        result?: T;
        error?: { message: string; status: number; code: string };
      },
    };
  };
  return { bridge, origin, rpc };
}

describe("v0 web bridge", () => {
  it("answers health without the session key and refuses cross-origin callers", async () => {
    const { origin } = await startBridge({ key: "session-secret" });

    const health = await fetch(`${origin}/v0/health`);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({
      ok: true,
      authRequired: true,
    });

    const crossOrigin = await fetch(`${origin}/v0/rpc/getStatus`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
        "X-Session-API-Key": "session-secret",
      },
      body: JSON.stringify({ args: [] }),
    });
    expect(crossOrigin.status).toBe(403);
  });

  it("requires the session key and then trusts the cookie it earns", async () => {
    const { origin, rpc } = await startBridge({ key: "session-secret" });

    const denied = await rpc("getStatus");
    expect(denied.status).toBe(401);
    expect(denied.body.error?.code).toBe("unauthorized");

    const keyed = await fetch(`${origin}/v0/rpc/getStatus`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Session-API-Key": "session-secret",
      },
      body: JSON.stringify({ args: [] }),
    });
    expect(keyed.status).toBe(200);
    const cookie = keyed.headers.get("set-cookie");
    expect(cookie).toContain("v0_web_auth=");

    const withCookie = await fetch(`${origin}/v0/rpc/getStatus`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie!.split(";")[0],
      },
      body: JSON.stringify({ args: [] }),
    });
    expect(withCookie.status).toBe(200);
  });

  it("stores a key v0 accepts, keeps it off the wire, and forgets it on disconnect", async () => {
    const seen: string[] = [];
    const store = memoryStore();
    const { rpc } = await startBridge({
      store,
      createClient: (apiKey: string) => {
        seen.push(apiKey);
        return fakeClient();
      },
    });

    const before = await rpc<{ connected: boolean }>("getStatus");
    expect(before.body.result?.connected).toBe(false);

    const connected = await rpc<{ connected: boolean }>("connect", [
      { apiKey: `  ${API_KEY}  ` },
    ]);
    expect(connected.status).toBe(200);
    expect(connected.body.result?.connected).toBe(true);
    expect(store.read("apiKey")).toBe(API_KEY);
    expect(seen).toEqual([API_KEY]);

    const status = await rpc("getStatus");
    expect(status.body.result).toMatchObject({
      connected: true,
      source: "stored",
    });
    expect(JSON.stringify(status.body)).not.toContain(API_KEY);

    const disconnected = await rpc<{ connected: boolean }>("disconnect");
    expect(disconnected.body.result?.connected).toBe(false);
    expect(store.read("apiKey")).toBeNull();
  });

  it("refuses a key v0 rejects and never saves it", async () => {
    const store = memoryStore();
    const { rpc } = await startBridge({
      store,
      createClient: () =>
        fakeClient({
          chats: {
            list: vi.fn(async () => ({
              error: { message: "Unauthorized" },
              response: { status: 401 },
            })),
          },
        }),
    });

    const result = await rpc("connect", [{ apiKey: API_KEY }]);
    expect(result.status).toBe(401);
    expect(result.body.error?.code).toBe("unauthorized");
    expect(store.read("apiKey")).toBeNull();
  });

  it("refuses malformed keys and unknown or non-POST methods", async () => {
    const { origin, rpc } = await startBridge();

    const missing = await rpc("connect", [{}]);
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe("invalid_request");

    const control = await rpc("connect", [{ apiKey: "v0_bad\nkey" }]);
    expect(control.status).toBe(400);

    const unknown = await rpc("deployEverything");
    expect(unknown.status).toBe(404);

    const get = await fetch(`${origin}/v0/rpc/getStatus`);
    expect(get.status).toBe(405);
  });

  it("tells the client to connect before it can build", async () => {
    const { rpc } = await startBridge();
    const result = await rpc("createChat", [{ message: "Build a page" }]);
    expect(result.status).toBe(400);
    expect(result.body.error?.code).toBe("not_connected");
  });

  it("builds in a chat, normalizes the polled message, and returns its files", async () => {
    const client = fakeClient();
    const { rpc } = await startBridge({ createClient: () => client });
    await rpc("connect", [{ apiKey: API_KEY }]);

    const created = await rpc<{ chatId: string; messageId: string }>(
      "createChat",
      [{ message: "  Build a landing page  ", title: "Landing" }],
    );
    expect(created.body.result).toEqual({
      chatId: "chat_1",
      messageId: "msg_1",
    });
    expect(client.chats.createAsync).toHaveBeenCalledWith({
      message: "Build a landing page",
      title: "Landing",
    });

    const message = await rpc<{ message: Record<string, unknown> }>(
      "getMessage",
      [{ chatId: "chat_1", messageId: "msg_1" }],
    );
    expect(message.body.result?.message).toEqual({
      id: "msg_1",
      role: "assistant",
      content: "Ready.",
      finishReason: "stop",
      filesStatus: "ready",
      updatedAt: "2026-12-27T00:00:00.000Z",
    });

    const followUp = await rpc("sendMessage", [
      { chatId: "chat_1", message: "Make it dark" },
    ]);
    expect(followUp.body.result).toEqual({
      chatId: "chat_1",
      messageId: "msg_2",
    });

    const files = await rpc("getFiles", [{ chatId: "chat_1" }]);
    expect(files.body.result).toEqual({
      files: [{ path: "index.html", content: "<h1>hi</h1>", encoding: "utf8" }],
    });
  });

  it("uses V0_API_KEY from the environment when a deployment sets it", async () => {
    const store = memoryStore();
    const { rpc } = await startBridge({
      env: { V0_API_KEY: API_KEY },
      store,
      createClient: () => fakeClient(),
    });

    const status = await rpc<{ connected: boolean; source: string }>(
      "getStatus",
    );
    expect(status.body.result).toMatchObject({
      connected: true,
      source: "env",
    });

    const disconnected = await rpc<{ connected: boolean }>("disconnect");
    expect(disconnected.body.result?.connected).toBe(true);
  });

  it("mounts only when a key protects a non-loopback bind", () => {
    const log = vi.fn();
    expect(mountV0WebBridge({ env: {}, host: "0.0.0.0", log })).toBeNull();
    expect(log).toHaveBeenCalled();

    expect(
      mountV0WebBridge({ env: {}, host: "127.0.0.1", log }),
    ).not.toBeNull();

    expect(
      mountV0WebBridge({
        env: { V0_WEB_KEY: "session-secret" },
        host: "0.0.0.0",
        log,
      }),
    ).not.toBeNull();
  });
});
