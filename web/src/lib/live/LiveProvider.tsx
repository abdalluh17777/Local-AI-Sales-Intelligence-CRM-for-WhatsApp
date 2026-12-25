import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import { LiveClient } from "@/lib/live/client";
import { LiveContext } from "@/lib/live/hooks";

/** Opens the live channel while mounted (inside the authenticated shell only). */
export function LiveProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [client] = useState(
    () =>
      new LiveClient({
        // After a reconnect, anything may have changed: refetch active queries.
        onReconnect: () => void queryClient.invalidateQueries(),
      }),
  );

  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);

  return <LiveContext.Provider value={client}>{children}</LiveContext.Provider>;
}
