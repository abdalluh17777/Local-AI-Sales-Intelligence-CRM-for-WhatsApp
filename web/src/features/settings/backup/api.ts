// Backups (admin): list, create now, download link, restore preparation ({"confirm": "RESTORE"}).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Backup, Page, RestoreResult } from "@/features/shared-crm/types";
import { api, listItems } from "@/lib/api/client";
import type { BackupSettings } from "@/lib/api/contract";

const enc = encodeURIComponent;

export const backupKeys = { list: ["backups"] as const };

/** Shown until the `backup` setting is saved once: the API's own defaults (app/schemas/settings.py BackupSettings). */
export const DEFAULT_BACKUP: BackupSettings = { nightly_at: "02:00", keep: 30, mirror_path: "", mirror_include_auth: false };

export const backupDownloadUrl = (name: string) => `/api/backups/${enc(name)}/download`;

export function useBackups(enabled = true) {
  return useQuery({
    queryKey: backupKeys.list,
    queryFn: async ({ signal }) => {
      const items = listItems(await api.get<Backup[] | Page<Backup>>("/api/backups", { signal }));
      return [...items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    },
    enabled,
  });
}

export function useCreateBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Backup>("/api/backups", { reason: "manual" }),
    onSuccess: (created) => {
      qc.setQueryData<Backup[]>(backupKeys.list, (old) =>
        old ? [created, ...old.filter((b) => b.name !== created.name)] : [created],
      );
      void qc.invalidateQueries({ queryKey: backupKeys.list });
    },
  });
}

export function useRestoreBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.post<RestoreResult>(`/api/backups/${enc(name)}/restore`, { confirm: "RESTORE" }),
    meta: { silent: true },
    // The API takes a safety backup first: refresh the list.
    onSuccess: () => void qc.invalidateQueries({ queryKey: backupKeys.list }),
  });
}
