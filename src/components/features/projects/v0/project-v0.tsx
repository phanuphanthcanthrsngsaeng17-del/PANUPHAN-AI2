import React from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConfirmationModal } from "#/components/shared/modals/confirmation-modal";
import { I18nKey } from "#/i18n/declaration";
import V0Service, {
  type V0ConnectionState,
  type V0Status,
} from "#/api/v0-service/v0-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { projectsQueryRoot } from "#/hooks/query/use-projects";
import {
  useProjectV0Link,
  useV0Status,
  v0QueryRoot,
} from "#/hooks/query/use-v0";
import { V0BuildPanel } from "./v0-build-panel";
import { V0ConnectForm } from "./v0-connect-form";
import { v0ErrorMessage } from "./v0-error-message";

/**
 * The project's v0 app building, like v0 itself: connect a v0 API key once
 * (the server keeps it), describe an app, then import the files v0 wrote
 * into the project as artifacts.
 */
export function ProjectV0({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const { t } = useTranslation("openhands");
  const queryClient = useQueryClient();
  const { backend } = useActiveBackend();
  const status = useV0Status();
  const link = useProjectV0Link(projectId);
  const [confirmingDisconnect, setConfirmingDisconnect] = React.useState(false);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: v0QueryRoot(backend) });
    queryClient.invalidateQueries({ queryKey: projectsQueryRoot(backend) });
  };

  const applyConnection = (next: V0ConnectionState) => {
    queryClient.setQueryData<V0Status | null>(
      [...v0QueryRoot(backend), "status"],
      (current) =>
        current
          ? { ...current, connected: next.connected, source: next.source }
          : current,
    );
  };

  const connect = useMutation({
    mutationFn: (apiKey: string) => V0Service.connect(apiKey),
    meta: { disableToast: true },
    onSuccess: (next) => {
      applyConnection(next);
      refresh();
    },
  });

  const disconnect = useMutation({
    mutationFn: () => V0Service.disconnect(),
    meta: { disableToast: true },
    onSuccess: (next) => {
      applyConnection(next);
      refresh();
    },
    onSettled: () => setConfirmingDisconnect(false),
  });

  // No bridge on this server (or a non-local backend): leave the section out.
  if (backend.kind !== "local" || !status.data) return null;

  const connectError = connect.isError
    ? v0ErrorMessage(connect.error, t)
    : null;

  return (
    <section
      data-testid="project-v0"
      aria-labelledby="project-v0-title"
      className="flex flex-col gap-3"
    >
      <h2
        id="project-v0-title"
        className="text-base font-medium text-foreground"
      >
        {t(I18nKey.V0$TITLE)}
      </h2>

      {!status.data.connected ? (
        <>
          <p className="text-sm text-muted">{t(I18nKey.V0$DESCRIPTION)}</p>
          <V0ConnectForm
            isConnecting={connect.isPending}
            errorMessage={connectError}
            onConnect={(apiKey) => connect.mutate(apiKey)}
          />
        </>
      ) : link.isLoading ? (
        <p className="text-sm text-muted">{t(I18nKey.PROJECTS$LOADING)}</p>
      ) : (
        <V0BuildPanel
          projectId={projectId}
          projectName={projectName}
          link={link.data ?? null}
          isDisconnecting={disconnect.isPending}
          onDisconnect={() => setConfirmingDisconnect(true)}
        />
      )}

      {link.isError ? (
        <p role="alert" className="text-sm text-danger">
          {v0ErrorMessage(link.error, t)}
        </p>
      ) : null}

      {confirmingDisconnect ? (
        <ConfirmationModal
          text={t(I18nKey.V0$DISCONNECT_CONFIRM)}
          confirmText={t(I18nKey.BUTTON$DISCONNECT)}
          isConfirming={disconnect.isPending}
          onCancel={() => setConfirmingDisconnect(false)}
          onConfirm={() => disconnect.mutate()}
        />
      ) : null}
    </section>
  );
}
