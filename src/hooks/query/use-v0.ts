import { useQuery } from "@tanstack/react-query";
import { isSdkHttpStatusError } from "#/api/agent-server-compatibility";
import ProjectsService from "#/api/projects-service/projects-service.api";
import V0Service, {
  probeV0WebBridge,
  type V0ChatFile,
  type V0Status,
} from "#/api/v0-service/v0-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import {
  V0_LINK_MEMORY_FILE,
  parseProjectV0Link,
  type ProjectV0Link,
} from "#/utils/v0-project-link";

/** Every v0 query names its backend, like the projects' own queries. */
export const v0QueryRoot = (backend: {
  id: string;
  connectionRevision?: number;
}) => ["v0", backend.id, backend.connectionRevision ?? 0] as const;

/**
 * The v0 bridge's status: null when this server does not host the bridge, so
 * the project page can leave the section out entirely.
 */
export function useV0Status() {
  const { backend } = useActiveBackend();
  return useQuery<V0Status | null>({
    queryKey: [...v0QueryRoot(backend), "status"],
    queryFn: async () => {
      if (!(await probeV0WebBridge())) return null;
      return V0Service.getStatus();
    },
    enabled: backend.kind === "local",
    staleTime: 60_000,
    retry: false,
    meta: { disableToast: true },
  });
}

/** The project's link to a v0 chat, kept in its `v0.md` memory. */
export function useProjectV0Link(projectId: string | undefined) {
  const { backend } = useActiveBackend();
  return useQuery<ProjectV0Link | null>({
    queryKey: [...v0QueryRoot(backend), "link", projectId],
    queryFn: async () => {
      try {
        const content = await ProjectsService.readMemory(
          projectId!,
          V0_LINK_MEMORY_FILE,
        );
        return parseProjectV0Link(content);
      } catch (error) {
        if (isSdkHttpStatusError(error, 404)) return null;
        throw error;
      }
    },
    enabled: !!projectId,
    staleTime: 10_000,
    meta: { disableToast: true },
  });
}

/** The files the linked v0 chat currently holds. */
export function useV0ChatFiles(chatId: string | null | undefined) {
  const { backend } = useActiveBackend();
  return useQuery<V0ChatFile[]>({
    queryKey: [...v0QueryRoot(backend), "files", chatId],
    queryFn: async () => (chatId ? V0Service.getFiles(chatId) : []),
    enabled: Boolean(chatId),
    staleTime: 30_000,
    retry: false,
    meta: { disableToast: true },
  });
}
