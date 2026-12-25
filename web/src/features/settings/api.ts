import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import type { SettingKey, Settings, SettingsMap } from "@/lib/api/contract";

export const settingsKeys = {
  all: ["settings"] as const,
};

export function useSettings() {
  return useQuery({
    queryKey: settingsKeys.all,
    queryFn: ({ signal }) => api.get<Settings>("/api/settings", { signal }),
  });
}

/** PUT /api/settings/{key} {value} (admin). The cache is updated with the saved value right away. */
export function useUpdateSetting<K extends SettingKey>(key: K) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (value: SettingsMap[K]) => api.put<unknown>(`/api/settings/${key}`, { value }),
    onSuccess: (_res, value) => {
      qc.setQueryData<Settings>(settingsKeys.all, (old) => ({ ...(old ?? {}), [key]: value }));
    },
  });
}
