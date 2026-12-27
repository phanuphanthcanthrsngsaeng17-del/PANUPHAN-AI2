import { http, HttpResponse } from "msw";

/**
 * MSW handlers for the Canvas server's v0 bridge (`/v0/*`, see
 * scripts/v0-web-bridge.mjs), so mock mode can walk the whole flow: connect a
 * key, build a chat, watch the turn finish, then import the files v0 wrote.
 *
 * State lives in memory and resets on every page load.
 */

const NOW = "2026-12-27T10:00:00.000Z";

const DEMO_FILES = [
  {
    path: "app/page.tsx",
    encoding: "utf8",
    content: [
      "export default function Home() {",
      "  return (",
      '    <main className="flex min-h-screen flex-col items-center justify-center gap-4">',
      '      <h1 className="text-4xl font-semibold">Kaffee & Kuchen</h1>',
      '      <p className="text-lg">Open every day from 7:00 to 19:00.</p>',
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  },
  {
    path: "app/layout.tsx",
    encoding: "utf8",
    content: [
      "export default function Layout({ children }: { children: React.ReactNode }) {",
      "  return (",
      '    <html lang="en">',
      "      <body>{children}</body>",
      "    </html>",
      "  );",
      "}",
      "",
    ].join("\n"),
  },
  {
    path: "README.md",
    encoding: "utf8",
    content: "# Kaffee & Kuchen\n\nA landing page built with v0.\n",
  },
];

let connected = false;
let chat: { id: string; title: string; filesReady: boolean } | null = null;
let messageSeq = 0;
let activeMessage: { id: string; polls: number } | null = null;

const json = (body: Parameters<typeof HttpResponse.json>[0], status = 200) =>
  HttpResponse.json(body, { status });

const error = (code: string, message: string, status: number) =>
  json({ error: { message, status, code } }, status);

/** The body shape every bridge method takes: `{ args: [params] }`. */
async function readParams(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as { args?: unknown[] };
    const first = body?.args?.[0];
    return typeof first === "object" && first !== null
      ? (first as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function startTurn(): { chatId: string; messageId: string } {
  messageSeq += 1;
  const handle = { chatId: chat!.id, messageId: `msg_demo_${messageSeq}` };
  activeMessage = { id: handle.messageId, polls: 0 };
  return handle;
}

export function resetMockV0(): void {
  connected = false;
  chat = null;
  messageSeq = 0;
  activeMessage = null;
}

export const V0_HANDLERS = [
  http.get("*/v0/health", () => json({ ok: true, authRequired: false })),

  http.post("*/v0/rpc/getStatus", () =>
    json({
      result: {
        connected,
        source: connected ? "stored" : null,
        authRequired: false,
        store: { kind: "memory", label: "memory" },
      },
    }),
  ),

  http.post("*/v0/rpc/connect", async ({ request }) => {
    const { apiKey } = await readParams(request);
    if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
      return error("invalid_request", "apiKey is required", 400);
    }
    if (apiKey.trim().startsWith("bad")) {
      return error(
        "unauthorized",
        "v0 API rejected the API key: Unauthorized",
        401,
      );
    }
    connected = true;
    return json({ result: { connected: true, source: "stored" } });
  }),

  http.post("*/v0/rpc/disconnect", () => {
    connected = false;
    chat = null;
    activeMessage = null;
    return json({ result: { connected: false, source: null } });
  }),

  http.post("*/v0/rpc/listChats", () =>
    json({
      result: {
        chats: chat
          ? [{ id: chat.id, title: chat.title, createdAt: NOW, updatedAt: NOW }]
          : [],
        cursor: null,
      },
    }),
  ),

  http.post("*/v0/rpc/createChat", async ({ request }) => {
    if (!connected)
      return error("not_connected", "Connect a v0 API key first.", 400);
    const { message, title } = await readParams(request);
    if (typeof message !== "string" || message.trim().length === 0) {
      return error("invalid_request", "message is required", 400);
    }
    chat = {
      id: "chat_demo",
      title: typeof title === "string" && title ? title : "v0 demo app",
      filesReady: false,
    };
    return json({ result: startTurn() });
  }),

  http.post("*/v0/rpc/sendMessage", async ({ request }) => {
    if (!connected || !chat) {
      return error("not_connected", "Connect a v0 API key first.", 400);
    }
    const { chatId, message } = await readParams(request);
    if (chatId !== chat.id) return error("upstream", "chat not found", 502);
    if (typeof message !== "string" || message.trim().length === 0) {
      return error("invalid_request", "message is required", 400);
    }
    chat.filesReady = false;
    return json({ result: startTurn() });
  }),

  http.post("*/v0/rpc/getMessage", async ({ request }) => {
    const { chatId, messageId } = await readParams(request);
    if (!chat || chatId !== chat.id || !activeMessage) {
      return error("upstream", "message not found", 502);
    }
    activeMessage.polls += 1;
    const settled = activeMessage.polls > 2;
    if (settled) chat.filesReady = true;
    return json({
      result: {
        message: {
          id: messageId,
          role: "assistant",
          content: settled
            ? "Built the coffee shop landing page."
            : "Writing the files…",
          finishReason: settled ? "stop" : null,
          filesStatus: settled ? "ready" : "pending",
          updatedAt: NOW,
        },
      },
    });
  }),

  http.post("*/v0/rpc/stopMessage", () => {
    activeMessage = null;
    return json({ result: { stopped: true } });
  }),

  http.post("*/v0/rpc/getFiles", async ({ request }) => {
    const { chatId } = await readParams(request);
    if (!chat || chatId !== chat.id) {
      return error("upstream", "chat not found", 502);
    }
    return json({ result: { files: chat.filesReady ? DEMO_FILES : [] } });
  }),
];
