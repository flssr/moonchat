import { useQuery, type QueryClient } from "@tanstack/react-query";
import { apiRequest, getDesktopAppMeta, isElectronBridge } from "../api.ts";
import type {
  GlobalConfig,
  PersonaItem,
  PresetItem,
  SamplePersonasResponse,
  StatusResponse,
} from "../types.ts";
import type { LocaleCode } from "../locale/types.ts";
import { queryKeys } from "./keys.ts";

export const STATUS_POLL_MS = 4_000;
export const CORE_STALE_MS = 30_000;

export function fetchStatus(options?: {
  signal?: AbortSignal;
}): Promise<StatusResponse> {
  return apiRequest<StatusResponse>("/api/status", {
    signal: options?.signal,
  });
}

export async function fetchPresets(options?: {
  signal?: AbortSignal;
}): Promise<PresetItem[]> {
  const res = await apiRequest<{ presets: PresetItem[] }>("/api/presets", {
    signal: options?.signal,
  });
  return res.presets ?? [];
}

export async function fetchGlobalConfig(options?: {
  signal?: AbortSignal;
}): Promise<GlobalConfig | null> {
  const res = await apiRequest<{ config: GlobalConfig }>("/api/config", {
    signal: options?.signal,
  });
  return res.config ?? null;
}

export async function fetchSamplePersonas(options?: {
  signal?: AbortSignal;
}): Promise<Record<LocaleCode, PersonaItem> | null> {
  const res = await apiRequest<SamplePersonasResponse>(
    "/api/personas/samples",
    {
      signal: options?.signal,
    },
  );
  return res.samples ?? null;
}

export function useStatusQuery(authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.status,
    queryFn: ({ signal }) => fetchStatus({ signal }),
    enabled: !authNeeded,
    refetchInterval: STATUS_POLL_MS,
  });
}

export function usePresetsQuery(authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.presets,
    queryFn: ({ signal }) => fetchPresets({ signal }),
    enabled: !authNeeded,
    staleTime: CORE_STALE_MS,
  });
}

export function useGlobalConfigQuery(authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.config,
    queryFn: ({ signal }) => fetchGlobalConfig({ signal }),
    enabled: !authNeeded,
    staleTime: CORE_STALE_MS,
  });
}

export function useSamplePersonasQuery(authNeeded: boolean) {
  return useQuery({
    queryKey: queryKeys.personas.samples,
    queryFn: ({ signal }) => fetchSamplePersonas({ signal }),
    enabled: !authNeeded,
    staleTime: Infinity,
  });
}

export function useDesktopAppMetaQuery() {
  return useQuery({
    queryKey: queryKeys.desktop.meta,
    queryFn: () => getDesktopAppMeta(),
    enabled: isElectronBridge(),
    staleTime: Infinity,
  });
}

export function invalidateCoreQueries(queryClient: QueryClient): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.status }),
    queryClient.invalidateQueries({ queryKey: queryKeys.presets }),
    queryClient.invalidateQueries({ queryKey: queryKeys.config }),
  ]).then(() => undefined);
}
