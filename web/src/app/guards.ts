// Route loaders that decide where an unauthenticated or first-run visitor goes:
//   needs_bootstrap → /setup;  not signed in → /login?next=…;  signed in on /login → /.
// Network failures are thrown so the root error element shows "الخادم لا يستجيب" and polls /health.

import { redirect, type LoaderFunctionArgs } from "react-router";

import { queryClient } from "@/app/query-client";
import { authKeys, authStatusQuery, fetchMeSilently } from "@/features/auth/api";
import { isApiError } from "@/lib/api/client";

async function isSignedIn(): Promise<boolean> {
  if (queryClient.getQueryData(authKeys.me)) return true;
  try {
    queryClient.setQueryData(authKeys.me, await fetchMeSilently());
    return true;
  } catch (err) {
    if (isApiError(err) && (err.status === 401 || err.status === 403)) return false;
    throw err;
  }
}

export async function protectedLoader({ request }: LoaderFunctionArgs) {
  const status = await queryClient.ensureQueryData(authStatusQuery);
  if (status.needs_bootstrap) return redirect("/setup");
  if (!(await isSignedIn())) {
    const url = new URL(request.url);
    const next = url.pathname + url.search;
    return redirect(next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`);
  }
  return null;
}

export async function loginLoader() {
  const status = await queryClient.ensureQueryData(authStatusQuery);
  if (status.needs_bootstrap) return redirect("/setup");
  if (await isSignedIn()) return redirect("/");
  return null;
}

export async function setupLoader() {
  // Always ask the server: bootstrap happens once, and a stale "needs_bootstrap" must not show this page again.
  const status = await queryClient.fetchQuery({ ...authStatusQuery, staleTime: 0 });
  if (!status.needs_bootstrap) return redirect((await isSignedIn()) ? "/" : "/login");
  return null;
}
