import type { Client } from "@sowuu/core/ipc";
import { QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import type { AppEvent } from "../bridge.ts";
import { toast } from "./ui.tsx";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } },
});

type Result<M extends keyof Client> = Awaited<ReturnType<Client[M]>>;
type Input<M extends keyof Client> = Parameters<Client[M]>[0];

/** A core method as live data: it is asked again whenever the core reports a change. */
export function useCore<M extends keyof Client>(
  method: M,
  params?: Input<M>,
  options: { enabled?: boolean; refetchInterval?: number } = {},
) {
  return useQuery({
    queryKey: [method, params ?? null],
    queryFn: () => call(method, params),
    placeholderData: (previous) => previous,
    ...options,
  });
}

export function call<M extends keyof Client>(method: M, params?: Input<M>): Promise<Result<M>> {
  return window.sowuu.call(method, ...([params] as Parameters<Client[M]>));
}

/** Runs something the user asked for and shows why it failed. */
export function useTask<I = void, O = unknown>(
  run: (input: I) => Promise<O>,
  onSuccess?: (output: O) => void,
) {
  return useMutation({
    mutationFn: run,
    onSuccess,
    onError: (error) => toast(error.message, "error"),
  });
}

const CONTENT = new Set(["list", "groups", "search", "read", "history"]);
type Listener = (uris: string[]) => void;
const listeners = new Set<Listener>();

export function onResourceChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function followCore(): () => void {
  return window.sowuu.onEvent((event: AppEvent) => {
    if (event.type === "change") {
      for (const listener of listeners) listener(event.uris);
      void queryClient.invalidateQueries({
        predicate: (q) => CONTENT.has(q.queryKey[0] as string),
      });
    } else if (event.type === "status") {
      void queryClient.invalidateQueries({
        predicate: (q) => !CONTENT.has(q.queryKey[0] as string),
      });
    } else {
      queryClient.setQueryData(["app"], event.state);
      if (event.state.phase === "ready") void queryClient.invalidateQueries();
    }
  });
}
