import { describe, expect, it } from "vitest";
import {
  parseProjectV0Link,
  serializeProjectV0Link,
  v0ChatUrl,
  type ProjectV0Link,
} from "./v0-project-link";

const link: ProjectV0Link = {
  chatId: "chat_abc123",
  title: "Coffee shop landing page",
  url: "https://v0.app/chat/chat_abc123",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

describe("project v0 link memory", () => {
  it("round-trips a chat link", () => {
    expect(parseProjectV0Link(serializeProjectV0Link(link))).toEqual(link);
  });

  it("reads a minimal memory written by hand", () => {
    const content = [
      "# v0",
      "",
      "```json",
      JSON.stringify({ chatId: "chat_min" }),
      "```",
    ].join("\n");

    expect(parseProjectV0Link(content)).toEqual({
      chatId: "chat_min",
      title: null,
      url: v0ChatUrl("chat_min"),
      updatedAt: "",
    });
  });

  it("ignores memory that carries no chat", () => {
    expect(parseProjectV0Link("# v0\n\nNotes only.")).toBeNull();
    expect(parseProjectV0Link('```json\n{"title":"x"}\n```')).toBeNull();
    expect(parseProjectV0Link("```json\nnot json\n```")).toBeNull();
  });

  it("builds a chat URL from its id", () => {
    expect(v0ChatUrl("chat_1")).toBe("https://v0.app/chat/chat_1");
  });
});
