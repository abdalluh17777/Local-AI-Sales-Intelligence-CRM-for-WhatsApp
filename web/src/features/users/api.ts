import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { authKeys } from "@/features/auth/api";
import { api, listItems } from "@/lib/api/client";
import type { CreateUserRequest, UpdateUserRequest, User, UserResponse } from "@/lib/api/contract";

export const userKeys = {
  all: ["users"] as const,
};

/** Accepts {items}, {users}, a bare array, or a single {user} for robustness against list shape changes. */
function toUser(data: User | UserResponse): User {
  return "user" in data ? data.user : data;
}

export function useUsers(enabled = true) {
  return useQuery({
    queryKey: userKeys.all,
    queryFn: async ({ signal }) => {
      const data = await api.get<{ items: User[] } | { users: User[] } | User[]>("/api/users", { signal });
      if (data && !Array.isArray(data) && "users" in data) return data.users;
      return listItems(data);
    },
    enabled,
  });
}

export function useCreateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateUserRequest) => toUser(await api.post<User | UserResponse>("/api/users", body)),
    meta: { silent: true },
    onSuccess: () => void qc.invalidateQueries({ queryKey: userKeys.all }),
  });
}

export function useUpdateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: UpdateUserRequest & { id: string }) =>
      toUser(await api.patch<User | UserResponse>(`/api/users/${encodeURIComponent(id)}`, body)),
    meta: { silent: true },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: userKeys.all });
      void qc.invalidateQueries({ queryKey: authKeys.me });
    },
  });
}
