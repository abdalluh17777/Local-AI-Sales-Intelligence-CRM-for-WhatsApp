import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, isApiError } from "@/lib/api/client";
import type {
  AuthStatus,
  BootstrapRequest,
  LoginRequest,
  MeResponse,
  UserResponse,
} from "@/lib/api/contract";

export const authKeys = {
  all: ["auth"] as const,
  status: ["auth", "status"] as const,
  me: ["auth", "me"] as const,
};

export const authStatusQuery = queryOptions({
  queryKey: authKeys.status,
  queryFn: ({ signal }) => api.get<AuthStatus>("/api/auth/status", { signal, silent401: true }),
  staleTime: 5 * 60_000,
  meta: { silent: true },
});

/** Used by the route guards: a 401 here is an answer ("not signed in"), not an error to redirect on. */
export const fetchMeSilently = () => api.get<MeResponse>("/api/auth/me", { silent401: true });

export const meQuery = queryOptions({
  queryKey: authKeys.me,
  queryFn: ({ signal }) => api.get<MeResponse>("/api/auth/me", { signal }),
  staleTime: 60_000,
});

export function useAuthStatus() {
  return useQuery(authStatusQuery);
}

export function useMe() {
  return useQuery(meQuery);
}

/** The signed-in user (the shell only renders after the guard loaded it). */
export function useCurrentUser() {
  return useMe().data?.user ?? null;
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => api.post<UserResponse>("/api/auth/login", body, { silent401: true }),
    meta: { silent: true }, // the form shows the error inline
    onSuccess: async () => {
      qc.setQueryData(authKeys.status, { needs_bootstrap: false });
      await qc.invalidateQueries({ queryKey: authKeys.me });
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<void>("/api/auth/logout", undefined, { silent401: true }),
    onSettled: () => {
      qc.removeQueries();
    },
  });
}

/** First run: create the admin account, then sign in with it. */
export function useBootstrap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: BootstrapRequest) => {
      const created = await api.post<UserResponse>("/api/auth/bootstrap", body, { silent401: true });
      // The API signs the new admin in (session cookie). Should a future version not do so, sign in explicitly.
      try {
        await fetchMeSilently();
      } catch (err) {
        if (!isApiError(err) || err.status !== 401) throw err;
        await api.post<UserResponse>("/api/auth/login", { email: body.email, password: body.password }, { silent401: true });
      }
      return created;
    },
    meta: { silent: true },
    onSuccess: async () => {
      qc.setQueryData(authKeys.status, { needs_bootstrap: false });
      await qc.invalidateQueries({ queryKey: authKeys.me });
    },
  });
}
