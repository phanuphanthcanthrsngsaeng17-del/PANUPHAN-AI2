import { beforeEach, describe, expect, it, vi } from "vitest";
import V0Service, {
  V0ServiceError,
  isV0MessageSettled,
  probeV0WebBridge,
} from "./v0-service.api";

const fetchMock = vi.fn();

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("V0Service", () => {
  it("reads the bridge status through its RPC endpoint", async () => {
    fetchMock.mockResolvedValueOnce(
      respond({
        result: {
          connected: true,
          source: "stored",
          authRequired: false,
          store: { kind: "memory", label: "memory" },
        },
      }),
    );

    const status = await V0Service.getStatus();

    expect(status.connected).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/v0/rpc/getStatus");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ args: [] });
  });

  it("keeps the bridge's error code when v0 rejects the key", async () => {
    fetchMock.mockResolvedValueOnce(
      respond(
        {
          error: {
            message: "v0 API rejected the API key: Unauthorized",
            status: 401,
            code: "unauthorized",
          },
        },
        401,
      ),
    );

    const error = await V0Service.connect("v0_bad").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(V0ServiceError);
    expect(error).toMatchObject({ status: 401, code: "unauthorized" });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ args: [{ apiKey: "v0_bad" }] });
  });

  it("reports a static HTML fallback as an unavailable bridge", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("<!doctype html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const error = await V0Service.getStatus().catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "unavailable" });
  });

  it("reports an unreachable server as an unavailable bridge", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Failed to fetch"));

    const error = await V0Service.getStatus().catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "unavailable" });
  });

  it("creates a chat, normalizes its message, and lists its files", async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond({ result: { chatId: "chat_1", messageId: "msg_1" } }),
      )
      .mockResolvedValueOnce(
        respond({
          result: {
            message: {
              id: "msg_1",
              role: "assistant",
              content: "Built it.",
              finishReason: "stop",
              filesStatus: "ready",
              updatedAt: "2026-12-27T00:00:00.000Z",
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        respond({
          result: {
            files: [
              { path: "index.html", content: "<h1>hi</h1>", encoding: "utf8" },
              { path: "broken" },
            ],
          },
        }),
      );

    const handle = await V0Service.createChat({ message: "Build a page" });
    expect(handle).toEqual({ chatId: "chat_1", messageId: "msg_1" });

    const message = await V0Service.getMessage("chat_1", "msg_1");
    expect(message).toMatchObject({
      id: "msg_1",
      finishReason: "stop",
      filesStatus: "ready",
      content: "Built it.",
    });

    const files = await V0Service.getFiles("chat_1");
    expect(files).toEqual([
      { path: "index.html", content: "<h1>hi</h1>", encoding: "utf8" },
    ]);
  });

  it("polls a turn until v0 finishes it and its files are ready", async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond({
          result: {
            message: {
              id: "msg_1",
              role: "assistant",
              content: "Working",
              finishReason: null,
              filesStatus: "pending",
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        respond({
          result: {
            message: {
              id: "msg_1",
              role: "assistant",
              content: "Wrote the app",
              finishReason: "stop",
              filesStatus: "pending",
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        respond({
          result: {
            message: {
              id: "msg_1",
              role: "assistant",
              content: "Wrote the app",
              finishReason: "stop",
              filesStatus: "ready",
            },
          },
        }),
      );

    const updates: string[] = [];
    const message = await V0Service.waitForMessage({
      chatId: "chat_1",
      messageId: "msg_1",
      intervalMs: 1,
      onUpdate: (update) => updates.push(String(update.filesStatus)),
    });

    expect(updates).toEqual(["pending", "pending", "ready"]);
    expect(message.finishReason).toBe("stop");
  });

  it("stops waiting when the turn is stopped and reports a timeout", async () => {
    fetchMock.mockImplementation(async () =>
      respond({
        result: {
          message: {
            id: "msg_1",
            role: "assistant",
            content: "Still working",
            finishReason: null,
            filesStatus: "pending",
          },
        },
      }),
    );

    const controller = new AbortController();
    const aborted = await V0Service.waitForMessage({
      chatId: "chat_1",
      messageId: "msg_1",
      intervalMs: 1,
      signal: controller.signal,
      onUpdate: () => controller.abort(),
    }).catch((e: unknown) => e);
    expect(aborted).toMatchObject({ code: "aborted" });

    const timedOut = await V0Service.waitForMessage({
      chatId: "chat_1",
      messageId: "msg_1",
      intervalMs: 1,
      timeoutMs: 5,
    }).catch((e: unknown) => e);
    expect(timedOut).toMatchObject({ code: "timeout" });
  });

  it("treats a turn as settled only when it finished and its files are ready", () => {
    const base = {
      id: "m1",
      role: "assistant",
      content: "",
      finishReason: null,
      filesStatus: null,
      updatedAt: null,
    };
    expect(isV0MessageSettled(base)).toBe(false);
    expect(
      isV0MessageSettled({
        ...base,
        finishReason: "stop",
        filesStatus: "pending",
      }),
    ).toBe(false);
    expect(
      isV0MessageSettled({
        ...base,
        finishReason: "stop",
        filesStatus: "ready",
      }),
    ).toBe(true);
  });

  it("probes the bridge by its health answer rather than any 200", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    await expect(probeV0WebBridge()).resolves.toBe(true);

    fetchMock.mockResolvedValueOnce(
      new Response("<!doctype html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );
    await expect(probeV0WebBridge()).resolves.toBe(false);
  });
});
