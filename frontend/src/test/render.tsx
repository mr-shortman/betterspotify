/** Test toolkit for component tests: render with providers and a stubbed fetch (AGENTS.md). */
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { vi } from "vitest";

export function renderWithProviders(
  ui: ReactElement,
  options: { route?: string; path?: string } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[options.route ?? "/"]}>
        {options.path === undefined ? (
          ui
        ) : (
          <Routes>
            <Route path={options.path} element={ui} />
          </Routes>
        )}
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

type Handler = (init?: RequestInit) => unknown | Response;

/** Stubs `globalThis.fetch`; handlers are keyed by `"METHOD /path"` (path without query string). */
export function mockFetch(handlers: Record<string, Handler>) {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const queryIndex = url.indexOf("?");
      let path = queryIndex === -1 ? url : url.slice(0, queryIndex);
      if (path.startsWith("http://") || path.startsWith("https://")) path = new URL(path).pathname;
      const handler = handlers[`${init?.method ?? "GET"} ${path}`];
      if (!handler) {
        return new Response(JSON.stringify({ error: { code: "not_found", message: "unmatched" } }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }
      const value = await handler(init);
      if (value instanceof Response) return value;
      return new Response(JSON.stringify(value ?? null), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
}
/** Picks a criterion in the menu of `ListTools`. */
export function sortBy(label: string): void {
  fireEvent.click(screen.getByRole("button", { name: /^Sort by: / }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: label }));
}
