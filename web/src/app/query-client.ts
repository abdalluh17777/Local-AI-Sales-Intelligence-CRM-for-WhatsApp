import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { toast } from "sonner";

import { TextWithPhones } from "@/components/PhoneText";
import { errorMessage, isApiError } from "@/lib/api/client";

/** Server messages may name a phone number: render it as an LTR island inside the Arabic toast (DESIGN.md 1). */
const errorToast = (error: unknown) => createElement(TextWithPhones, { text: errorMessage(error) });

declare module "@tanstack/react-query" {
  interface Register {
    defaultError: Error;
    /** silent: no toast on failure (the screen shows the error itself, or failures are expected). */
    queryMeta: { silent?: boolean };
    mutationMeta: { silent?: boolean };
  }
}

const isAuthError = (err: unknown) => isApiError(err) && err.status === 401;

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // Background refetch failures (data already on screen) become a toast; first-load failures are shown inline.
    onError: (error, query) => {
      if (query.meta?.silent || isAuthError(error) || query.state.data === undefined) return;
      toast.error(errorToast(error), { id: `query:${query.queryHash}` });
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      if (mutation.meta?.silent || isAuthError(error)) return;
      toast.error(errorToast(error));
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      // Retry only network and server errors, twice; 4xx answers are final.
      retry: (count, error) => isApiError(error) && (error.status === 0 || error.status >= 500) && count < 2,
    },
    mutations: { retry: false },
  },
});
