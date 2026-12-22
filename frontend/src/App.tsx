import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ApiError } from "./lib/api";
import { routes } from "./routes";

/** One retry, except for YouTube Music: the server already tried again, or must not (SPEC §3.9). */
function retry(failures: number, error: Error): boolean {
  return failures < 1 && !(error instanceof ApiError && error.code.startsWith("ytmusic_"));
}

export const queryDefaults = {
  queries: {
    staleTime: 30_000,
    retry,
    refetchOnWindowFocus: false,
    networkMode: "always" as const,
  },
  mutations: { networkMode: "always" as const },
};

const queryClient = new QueryClient({ defaultOptions: queryDefaults });

const router = createBrowserRouter(routes);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
