import type { V0ChatFile } from "#/api/v0-service/v0-service.api";

/**
 * Project artifacts are flat names of letters, digits, spaces and `._()+-`
 * (see the agent-server's `valid_artifact_name`), so a v0 file path like
 * `src/app/page.tsx` becomes `src__app__page.tsx` on the way in.
 */
const DISALLOWED_CHARS = /[^A-Za-z0-9._()+-]/g;
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const MAX_ARTIFACT_NAME_CHARS = 200;

export function v0ArtifactName(path: string): string {
  const flattened = path
    .replace(/^\.?[/\\]+/, "")
    .replace(/[/\\]+/g, "__")
    .replace(DISALLOWED_CHARS, "_")
    .slice(0, MAX_ARTIFACT_NAME_CHARS)
    .replace(/[. ]+$/, "");
  const named = flattened || "v0-file";
  const prefixed = /^[A-Za-z0-9]/.test(named) ? named : `v0_${named}`;
  return WINDOWS_DEVICE_NAME.test(prefixed) ? `v0_${prefixed}` : prefixed;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  css: "text/css",
  gif: "image/gif",
  htm: "text/html",
  html: "text/html",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript",
  json: "application/json",
  jsx: "text/javascript",
  md: "text/markdown",
  mjs: "text/javascript",
  png: "image/png",
  svg: "image/svg+xml",
  ts: "text/plain",
  tsx: "text/plain",
  txt: "text/plain",
  webp: "image/webp",
};

export function mimeForV0Path(path: string): string {
  const extension = path.toLowerCase().split(".").pop() ?? "";
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

function decodeBase64(content: string): Uint8Array<ArrayBuffer> {
  const binary = atob(content);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** One v0 file as the browser File a project artifact upload takes. */
export function v0FileForUpload(file: V0ChatFile): File {
  const name = v0ArtifactName(file.path);
  const type = mimeForV0Path(file.path);
  if (file.encoding === "base64") {
    return new File([decodeBase64(file.content)], name, { type });
  }
  return new File([file.content], name, { type });
}
