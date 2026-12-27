import React from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, ExternalLink, Send, Sparkles, Square } from "lucide-react";
import { BrandButton } from "#/components/features/settings/brand-button";
import { I18nKey } from "#/i18n/declaration";
import ProjectsService from "#/api/projects-service/projects-service.api";
import V0Service, {
  V0ServiceError,
  type V0ChatFile,
  type V0ChatHandle,
  type V0Message,
} from "#/api/v0-service/v0-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { projectsQueryRoot } from "#/hooks/query/use-projects";
import { useV0ChatFiles, v0QueryRoot } from "#/hooks/query/use-v0";
import { v0FileForUpload } from "#/utils/v0-chat-files";
import { formControlMultilineFieldClassName } from "#/utils/form-control-classes";
import {
  V0_LINK_MEMORY_FILE,
  serializeProjectV0Link,
  v0ChatUrl,
  type ProjectV0Link,
} from "#/utils/v0-project-link";
import { cn } from "#/utils/utils";
import { V0Mark } from "./v0-mark";
import { v0ErrorMessage } from "./v0-error-message";

interface V0BuildPanelProps {
  projectId: string;
  projectName: string;
  /** The project's linked v0 chat, once it has one. */
  link: ProjectV0Link | null;
  isDisconnecting: boolean;
  onDisconnect: () => void;
}

/**
 * The connected v0 panel: describe an app (or a change to it), watch the
 * turn finish, then bring the chat's files into the project as artifacts.
 */
export function V0BuildPanel({
  projectId,
  projectName,
  link,
  isDisconnecting,
  onDisconnect,
}: V0BuildPanelProps) {
  const { t } = useTranslation("openhands");
  const queryClient = useQueryClient();
  const { backend } = useActiveBackend();
  const [prompt, setPrompt] = React.useState("");
  const [progress, setProgress] = React.useState<V0Message | null>(null);
  const [activeTurn, setActiveTurn] = React.useState<{
    chatId: string;
    messageId: string;
  } | null>(null);
  // The chat this page started, kept even when the project's memory write
  // could not record it, so the work is never lost from the page.
  const [sessionChat, setSessionChat] = React.useState<{
    chatId: string;
    title: string;
  } | null>(null);
  const [importedCount, setImportedCount] = React.useState<number | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const trimmed = prompt.trim();

  // Leaving the page stops the wait; the chat itself keeps building on v0.
  React.useEffect(() => () => abortRef.current?.abort(), []);

  const chatId = link?.chatId ?? sessionChat?.chatId ?? null;
  const chatTitle = link
    ? (link.title ?? link.chatId)
    : (sessionChat?.title ?? t(I18nKey.V0$NEW_CHAT));
  const chatUrl = link?.url ?? (chatId ? v0ChatUrl(chatId) : null);
  const files = useV0ChatFiles(chatId);
  const chatFiles = files.data ?? [];

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: v0QueryRoot(backend) });
    queryClient.invalidateQueries({ queryKey: projectsQueryRoot(backend) });
  };

  const rememberChat = (handle: V0ChatHandle) => {
    const next: ProjectV0Link = {
      chatId: handle.chatId,
      title: projectName,
      url: v0ChatUrl(handle.chatId),
      updatedAt: new Date().toISOString(),
    };
    // Remember the chat at once: a reload, or a turn that fails later, still
    // finds it. The build itself does not depend on the memory write.
    void ProjectsService.writeMemory(
      projectId,
      V0_LINK_MEMORY_FILE,
      serializeProjectV0Link(next),
    ).catch(() => undefined);
    queryClient.invalidateQueries({ queryKey: v0QueryRoot(backend) });
  };

  const build = useMutation({
    mutationFn: async (message: string) => {
      const controller = new AbortController();
      abortRef.current = controller;
      const existingChatId = link?.chatId ?? sessionChat?.chatId ?? null;
      let handle: V0ChatHandle;
      if (existingChatId) {
        handle = await V0Service.sendMessage(existingChatId, message);
      } else {
        handle = await V0Service.createChat({ message, title: projectName });
        setSessionChat({ chatId: handle.chatId, title: projectName });
        rememberChat(handle);
      }
      setActiveTurn({ chatId: handle.chatId, messageId: handle.messageId });
      const final = await V0Service.waitForMessage({
        chatId: handle.chatId,
        messageId: handle.messageId,
        signal: controller.signal,
        onUpdate: setProgress,
      });
      setProgress(final);
      return final;
    },
    meta: { disableToast: true },
    onSuccess: (message) => {
      setPrompt("");
      setImportedCount(null);
      if (message.finishReason === "error") return;
      refresh();
    },
    onSettled: () => {
      abortRef.current = null;
      setActiveTurn(null);
    },
  });

  const stop = useMutation({
    mutationFn: async () => {
      if (activeTurn) {
        await V0Service.stopMessage(
          activeTurn.chatId,
          activeTurn.messageId,
        ).catch(() => undefined);
      }
      abortRef.current?.abort();
    },
    meta: { disableToast: true },
  });

  const importFiles = useMutation({
    mutationFn: async (toImport: V0ChatFile[]) => {
      for (const file of toImport) {
        await ProjectsService.uploadArtifact(projectId, v0FileForUpload(file));
      }
      return toImport.length;
    },
    meta: { disableToast: true },
    onSuccess: (count) => {
      setImportedCount(count);
      queryClient.invalidateQueries({ queryKey: projectsQueryRoot(backend) });
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmed || build.isPending) return;
    setProgress(null);
    build.mutate(trimmed);
  };

  const stopped =
    build.error instanceof V0ServiceError && build.error.code === "aborted";
  const turnFailed =
    !build.isPending && progress?.finishReason === "error" && !build.isError;
  const busy = build.isPending;

  return (
    <div
      data-testid="v0-build-panel"
      className="flex flex-col gap-3 rounded-lg border border-control bg-base-secondary px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            <V0Mark />
            <span className="truncate" data-testid="v0-chat-title">
              {chatTitle}
            </span>
          </p>
          {chatUrl ? (
            <a
              data-testid="v0-chat-url"
              href={chatUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-1 text-xs text-link underline"
            >
              {t(I18nKey.V0$OPEN)}
              <ExternalLink width={12} height={12} aria-hidden />
            </a>
          ) : null}
        </div>
        <BrandButton
          testId="v0-disconnect"
          type="button"
          variant="secondary"
          isDisabled={busy || isDisconnecting}
          aria-busy={isDisconnecting}
          onClick={onDisconnect}
        >
          {t(I18nKey.BUTTON$DISCONNECT)}
        </BrandButton>
      </div>

      <form className="flex flex-col gap-2" onSubmit={submit}>
        <label
          htmlFor="v0-prompt"
          className="text-sm font-medium text-foreground"
        >
          {t(I18nKey.V0$PROMPT_LABEL)}
        </label>
        <textarea
          id="v0-prompt"
          data-testid="v0-prompt"
          rows={3}
          className={cn(formControlMultilineFieldClassName, "resize-y")}
          value={prompt}
          disabled={busy}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <BrandButton
            testId="v0-build"
            type="submit"
            variant="primary"
            isDisabled={!trimmed || busy}
            aria-busy={busy}
            startContent={
              link ? (
                <Send width={14} height={14} aria-hidden />
              ) : (
                <Sparkles width={14} height={14} aria-hidden />
              )
            }
          >
            {busy
              ? t(I18nKey.V0$BUILDING)
              : link
                ? t(I18nKey.V0$REFINE)
                : t(I18nKey.V0$BUILD)}
          </BrandButton>
          {busy ? (
            <BrandButton
              testId="v0-stop"
              type="button"
              variant="secondary"
              isDisabled={stop.isPending}
              aria-busy={stop.isPending}
              startContent={<Square width={12} height={12} aria-hidden />}
              onClick={() => stop.mutate()}
            >
              {t(I18nKey.BUTTON$STOP)}
            </BrandButton>
          ) : null}
        </div>
      </form>

      {stopped ? (
        <p
          data-testid="v0-stopped"
          role="status"
          className="text-xs text-muted"
        >
          {t(I18nKey.V0$STOPPED)}
        </p>
      ) : build.isError ? (
        <p role="alert" className="text-sm text-danger">
          {v0ErrorMessage(build.error, t)}
        </p>
      ) : null}

      {turnFailed ? (
        <p role="alert" className="text-sm text-danger">
          {t(I18nKey.V0$FAILED, {
            reason: progress?.content || progress?.finishReason || "",
          })}
        </p>
      ) : null}

      {chatId ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-foreground">
              {t(I18nKey.V0$FILES_TITLE)}
            </h3>
            <BrandButton
              testId="v0-import"
              type="button"
              variant="secondary"
              isDisabled={
                chatFiles.length === 0 || busy || importFiles.isPending
              }
              aria-busy={importFiles.isPending}
              startContent={<Download width={14} height={14} aria-hidden />}
              onClick={() => importFiles.mutate(chatFiles)}
            >
              {t(I18nKey.V0$IMPORT)}
            </BrandButton>
          </div>
          {files.isLoading ? (
            <p className="text-xs text-muted">{t(I18nKey.PROJECTS$LOADING)}</p>
          ) : chatFiles.length === 0 ? (
            <p className="text-xs text-muted">{t(I18nKey.V0$FILES_EMPTY)}</p>
          ) : (
            <ul data-testid="v0-files" className="flex flex-col gap-1">
              {chatFiles.map((file) => (
                <li
                  key={file.path}
                  className="truncate font-mono text-xs text-muted"
                >
                  {file.path}
                </li>
              ))}
            </ul>
          )}
          {importedCount !== null ? (
            <p
              data-testid="v0-imported"
              role="status"
              className="text-xs text-muted"
            >
              {t(I18nKey.V0$IMPORTED, { count: importedCount })}
            </p>
          ) : null}
          {importFiles.isError ? (
            <p role="alert" className="text-sm text-danger">
              {v0ErrorMessage(importFiles.error, t)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
