import { createContext, useContext, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { LiveEvent } from "@/lib/api/contract";
import type { LiveClient, LiveStatus } from "@/lib/live/client";

export const LiveContext = createContext<LiveClient | null>(null);

/**
 * Run `handler` for every live event of `type` ("*" for all) while the component is mounted.
 * The handler always sees the latest props/state; it does not need to be memoised.
 *
 *   useLiveEvents<Notification>("notification", (payload) => toast(payload.title));
 */
export function useLiveEvents<T = unknown>(type: string, handler: (payload: T, event: LiveEvent<T>) => void): void {
  const client = useContext(LiveContext);
  const onEvent = useEffectEvent((event: LiveEvent) => handler(event.payload as T, event as LiveEvent<T>));
  useEffect(() => {
    if (!client) return;
    return client.subscribe(type, (event) => onEvent(event));
  }, [client, type]);
}

const idle = (): LiveStatus => "idle";
const noopSubscribe = () => () => {};

/** Connection state of the live channel ("open", "connecting", "reconnecting", "idle"). */
export function useLiveStatus(): LiveStatus {
  const client = useContext(LiveContext);
  return useSyncExternalStore(
    client ? (cb) => client.subscribeStatus(cb) : noopSubscribe,
    client ? () => client.status : idle,
    idle,
  );
}
