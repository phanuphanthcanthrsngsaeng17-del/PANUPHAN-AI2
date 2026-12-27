import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nKey } from "#/i18n/declaration";
import type {
  V0ChatFile,
  V0Message,
  V0Status,
} from "#/api/v0-service/v0-service.api";
import type { ProjectV0Link } from "#/utils/v0-project-link";
import { ProjectV0 } from "./project-v0";

const mocks = vi.hoisted(() => ({
  useV0Status: vi.fn(),
  useProjectV0Link: vi.fn(),
  useV0ChatFiles: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  createChat: vi.fn(),
  sendMessage: vi.fn(),
  waitForMessage: vi.fn(),
  stopMessage: vi.fn(),
  writeMemory: vi.fn(),
  uploadArtifact: vi.fn(),
}));

vi.mock("#/hooks/query/use-v0", async (importOriginal) => {
  const actual = await importOriginal<typeof import("#/hooks/query/use-v0")>();
  return {
    ...actual,
    useV0Status: mocks.useV0Status,
    useProjectV0Link: mocks.useProjectV0Link,
    useV0ChatFiles: mocks.useV0ChatFiles,
  };
});

vi.mock("#/api/v0-service/v0-service.api", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("#/api/v0-service/v0-service.api")>();
  const service = {
    connect: mocks.connect,
    disconnect: mocks.disconnect,
    createChat: mocks.createChat,
    sendMessage: mocks.sendMessage,
    waitForMessage: mocks.waitForMessage,
    stopMessage: mocks.stopMessage,
  };
  return { ...actual, default: service, V0Service: service };
});

vi.mock("#/api/projects-service/projects-service.api", () => ({
  default: {
    writeMemory: mocks.writeMemory,
    uploadArtifact: mocks.uploadArtifact,
  },
}));

const status: V0Status = {
  connected: true,
  source: "stored",
  authRequired: false,
  store: { kind: "memory", label: "memory" },
};

const link: ProjectV0Link = {
  chatId: "chat_1",
  title: "Coffee shop site",
  url: "https://v0.app/chat/chat_1",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

const chatFiles: V0ChatFile[] = [
  { path: "index.html", content: "<h1>hi</h1>", encoding: "utf8" },
];

const settled: V0Message = {
  id: "msg_1",
  role: "assistant",
  content: "Done.",
  finishReason: "stop",
  filesStatus: "ready",
  updatedAt: "2026-12-27T00:00:00.000Z",
};

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectV0 projectId="p1" projectName="Demo site" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useV0Status.mockReturnValue({
    data: status,
    isLoading: false,
    isError: false,
  });
  mocks.useProjectV0Link.mockReturnValue({
    data: null,
    isLoading: false,
    isError: false,
  });
  mocks.useV0ChatFiles.mockReturnValue({
    data: chatFiles,
    isLoading: false,
    isError: false,
  });
  mocks.writeMemory.mockResolvedValue({});
  mocks.uploadArtifact.mockResolvedValue({ name: "index.html" });
  mocks.waitForMessage.mockResolvedValue(settled);
});

describe("ProjectV0", () => {
  it("stays out of the page when the server has no v0 bridge", () => {
    mocks.useV0Status.mockReturnValue({
      data: null,
      isLoading: false,
      isError: false,
    });
    show();

    expect(screen.queryByTestId("project-v0")).not.toBeInTheDocument();
  });

  it("connects a v0 API key and keeps it on the server", async () => {
    mocks.useV0Status.mockReturnValue({
      data: { ...status, connected: false, source: null },
      isLoading: false,
      isError: false,
    });
    mocks.connect.mockResolvedValue({ connected: true, source: "stored" });
    show();

    fireEvent.change(screen.getByTestId("v0-api-key-input"), {
      target: { value: "  v0_secret  " },
    });
    fireEvent.click(screen.getByTestId("v0-connect"));

    await waitFor(() =>
      expect(mocks.connect).toHaveBeenCalledWith("v0_secret"),
    );
  });

  it("says so when v0 rejects the API key", async () => {
    mocks.useV0Status.mockReturnValue({
      data: { ...status, connected: false, source: null },
      isLoading: false,
      isError: false,
    });
    const { V0ServiceError } = await import("#/api/v0-service/v0-service.api");
    mocks.connect.mockRejectedValue(
      new V0ServiceError("Unauthorized", 401, "unauthorized"),
    );
    show();

    fireEvent.change(screen.getByTestId("v0-api-key-input"), {
      target: { value: "bad" },
    });
    fireEvent.click(screen.getByTestId("v0-connect"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      I18nKey.V0$TOKEN_INVALID,
    );
  });

  it("builds a new chat from the prompt and remembers it in the project", async () => {
    mocks.createChat.mockResolvedValue({
      chatId: "chat_1",
      messageId: "msg_1",
    });
    show();

    const build = screen.getByTestId("v0-build");
    expect(build).toBeDisabled();

    fireEvent.change(screen.getByTestId("v0-prompt"), {
      target: { value: "  Build a landing page  " },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("v0-build"));
    });

    await waitFor(() =>
      expect(mocks.createChat).toHaveBeenCalledWith({
        message: "Build a landing page",
        title: "Demo site",
      }),
    );
    await waitFor(() =>
      expect(mocks.waitForMessage).toHaveBeenCalledWith(
        expect.objectContaining({ chatId: "chat_1", messageId: "msg_1" }),
      ),
    );
    await waitFor(() => expect(mocks.writeMemory).toHaveBeenCalled());
    const [projectId, name, content] = mocks.writeMemory.mock.calls[0];
    expect(projectId).toBe("p1");
    expect(name).toBe("v0.md");
    expect(content).toContain('"chatId": "chat_1"');
    expect(content).toContain("https://v0.app/chat/chat_1");
  });

  it("sends a follow-up to the linked chat and imports its files as artifacts", async () => {
    mocks.useProjectV0Link.mockReturnValue({
      data: link,
      isLoading: false,
      isError: false,
    });
    mocks.sendMessage.mockResolvedValue({
      chatId: "chat_1",
      messageId: "msg_2",
    });
    show();

    expect(screen.getByTestId("v0-chat-url")).toHaveAttribute(
      "href",
      "https://v0.app/chat/chat_1",
    );
    fireEvent.change(screen.getByTestId("v0-prompt"), {
      target: { value: "Make it dark" },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("v0-build"));
    });

    await waitFor(() =>
      expect(mocks.sendMessage).toHaveBeenCalledWith("chat_1", "Make it dark"),
    );
    expect(mocks.createChat).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mocks.waitForMessage).toHaveBeenCalledWith(
        expect.objectContaining({ chatId: "chat_1", messageId: "msg_2" }),
      ),
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("v0-import"));
    });

    await waitFor(() =>
      expect(mocks.uploadArtifact).toHaveBeenCalledWith(
        "p1",
        expect.objectContaining({ name: "index.html" }),
      ),
    );
    expect(await screen.findByTestId("v0-imported")).toHaveTextContent(
      I18nKey.V0$IMPORTED,
    );
  });

  it("shows v0's own failure when the turn ends in an error", async () => {
    mocks.useProjectV0Link.mockReturnValue({
      data: link,
      isLoading: false,
      isError: false,
    });
    mocks.sendMessage.mockResolvedValue({
      chatId: "chat_1",
      messageId: "msg_2",
    });
    mocks.waitForMessage.mockResolvedValue({
      ...settled,
      finishReason: "error",
      content: "The model failed",
    });
    show();

    fireEvent.change(screen.getByTestId("v0-prompt"), {
      target: { value: "Make it dark" },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("v0-build"));
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      I18nKey.V0$FAILED,
    );
  });

  it("disconnects v0 after confirming", async () => {
    mocks.useProjectV0Link.mockReturnValue({
      data: link,
      isLoading: false,
      isError: false,
    });
    mocks.disconnect.mockResolvedValue({ connected: false, source: null });
    show();

    fireEvent.click(screen.getByTestId("v0-disconnect"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-button"));
    });

    await waitFor(() => expect(mocks.disconnect).toHaveBeenCalled());
  });
});
