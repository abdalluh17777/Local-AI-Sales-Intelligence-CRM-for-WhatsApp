import { createBrowserRouter } from "react-router";
import { toast } from "sonner";

import { queryClient } from "@/app/query-client";
import { routes } from "@/app/routes";
import { authKeys } from "@/features/auth/api";
import { setUnauthorizedHandler } from "@/lib/api/client";
import { ar } from "@/lib/i18n/ar";

export const router = createBrowserRouter(routes);

// Any 401 outside /login and /setup: forget the session, go to /login?next=<here>, then drop all cached data
// (nothing from the previous session stays in memory for the next user).
let redirecting = false;
setUnauthorizedHandler(() => {
  if (redirecting) return;
  const { pathname, search } = router.state.location;
  if (pathname === "/login" || pathname === "/setup") return;
  redirecting = true;
  queryClient.removeQueries({ queryKey: authKeys.all });
  toast.error(ar.errors.unauthorized, { id: "session-expired" });
  void router
    .navigate(`/login?next=${encodeURIComponent(pathname + search)}`, { replace: true })
    .finally(() => {
      queryClient.clear();
      redirecting = false;
    });
});
