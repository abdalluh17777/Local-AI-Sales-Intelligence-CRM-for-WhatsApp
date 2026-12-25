import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import type { SearchResults } from "@/lib/api/contract";

export const searchKeys = {
  query: (q: string) => ["search", q] as const,
};

/** Server-side FTS with Arabic normalisation (GET /api/search). Pass an already debounced query. */
export function useSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: searchKeys.query(term),
    queryFn: async ({ signal }) => {
      const data = await api.get<Partial<SearchResults>>("/api/search", {
        query: { q: term, kinds: "companies,contacts,messages", limit: 20 },
        signal,
      });
      return {
        companies: data?.companies ?? [],
        contacts: data?.contacts ?? [],
        messages: data?.messages ?? [],
      } satisfies SearchResults;
    },
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    meta: { silent: true },
  });
}
