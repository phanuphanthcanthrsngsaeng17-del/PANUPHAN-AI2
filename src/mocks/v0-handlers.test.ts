import { afterEach, describe, expect, it } from "vitest";
import { resetMockV0 } from "#/mocks/v0-handlers";

const BRIDGE = "http://127.0.0.1:8000/v0";

const rpc = (method: string, params: Record<string, unknown> = {}) =>
  fetch(`${BRIDGE}/rpc/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ args: [params] }),
  });

afterEach(() => {
  resetMockV0();
});

describe("v0 bridge MSW handlers", () => {
  it("answers health and starts disconnected", async () => {
    const health = await fetch(`${BRIDGE}/health`);
    await expect(health.json()).resolves.toEqual({
      ok: true,
      authRequired: false,
    });

    const status = await (await rpc("getStatus")).json();
    expect(status.result).toMatchObject({ connected: false, source: null });
  });

  it("rejects a key v0 would refuse and accepts any other", async () => {
    const bad = await rpc("connect", { apiKey: "bad_key" });
    expect(bad.status).toBe(401);
    expect((await bad.json()).error.code).toBe("unauthorized");

    const good = await rpc("connect", { apiKey: "v0_mock_key" });
    expect(good.status).toBe(200);
    const status = await (await rpc("getStatus")).json();
    expect(status.result).toMatchObject({ connected: true, source: "stored" });
  });

  it("walks a build from the chat to the files v0 wrote", async () => {
    await rpc("connect", { apiKey: "v0_mock_key" });
    const created = await (
      await rpc("createChat", { message: "Build a coffee shop page" })
    ).json();
    expect(created.result.chatId).toBe("chat_demo");

    const readMessage = async () =>
      (await (await rpc("getMessage", created.result)).json()).result.message;

    expect((await readMessage()).filesStatus).toBe("pending");
    await readMessage();
    const settled = await readMessage();
    expect(settled.finishReason).toBe("stop");
    expect(settled.filesStatus).toBe("ready");

    const files = await (
      await rpc("getFiles", { chatId: created.result.chatId })
    ).json();
    expect(files.result.files.map((f: { path: string }) => f.path)).toEqual([
      "app/page.tsx",
      "app/layout.tsx",
      "README.md",
    ]);
  });

  it("forgets the chat on disconnect", async () => {
    await rpc("connect", { apiKey: "v0_mock_key" });
    const created = await (
      await rpc("createChat", { message: "Build" })
    ).json();

    const disconnected = await (await rpc("disconnect")).json();
    expect(disconnected.result).toMatchObject({ connected: false });

    const files = await rpc("getFiles", { chatId: created.result.chatId });
    expect(files.status).toBe(502);
  });
});
