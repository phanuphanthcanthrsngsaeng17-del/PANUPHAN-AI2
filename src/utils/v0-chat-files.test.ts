import { describe, expect, it } from "vitest";
import {
  mimeForV0Path,
  v0ArtifactName,
  v0FileForUpload,
} from "./v0-chat-files";

describe("v0 chat file import", () => {
  it.each([
    ["index.html", "index.html"],
    ["src/app/page.tsx", "src__app__page.tsx"],
    ["./components/[id]/card.tsx", "components___id___card.tsx"],
    ["con", "v0_con"],
    ["-weird.txt", "v0_-weird.txt"],
    ["", "v0-file"],
  ])("flattens %s into the artifact name %s", (path, expected) => {
    const name = v0ArtifactName(path);
    expect(name).toBe(expected);
    // Project artifacts accept only these characters, a letter or digit
    // first, and no trailing dot or space.
    expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._()+-]*$/);
  });

  it("keeps an artifact name inside the server's length limit", () => {
    const name = v0ArtifactName(`${"a".repeat(120)}/${"b".repeat(200)}.tsx`);
    expect(name.length).toBeLessThanOrEqual(200);
  });

  it("types the upload from the file's extension", () => {
    expect(mimeForV0Path("index.html")).toBe("text/html");
    expect(mimeForV0Path("public/logo.png")).toBe("image/png");
    expect(mimeForV0Path("tsconfig.json")).toBe("application/json");
    expect(mimeForV0Path("Makefile")).toBe("application/octet-stream");
  });

  it("turns a utf8 file and a base64 file into uploadable Files", async () => {
    const text = v0FileForUpload({
      path: "app/page.tsx",
      content: "export default function Page() { return null; }",
      encoding: "utf8",
    });
    expect(text.name).toBe("app__page.tsx");
    expect(text.type).toBe("text/plain");
    await expect(text.text()).resolves.toBe(
      "export default function Page() { return null; }",
    );

    const binary = v0FileForUpload({
      path: "public/dot.png",
      content: btoa("PNG"),
      encoding: "base64",
    });
    expect(binary.name).toBe("public__dot.png");
    expect(binary.type).toBe("image/png");
    await expect(binary.text()).resolves.toBe("PNG");
  });
});
