import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Analyzer, Analyzers, Me } from "../lib/types";
import { AnalyzePrivateSetting } from "../settings/AnalyzePrivateSetting";
import { mockFetch, renderWithProviders } from "../test/render";
import { analyzerComposeFile, AnalyzersSection } from "./AnalyzersSection";

function analyzer(overrides: Partial<Analyzer> = {}): Analyzer {
  return { id: 1, name: "PC", online: true, last_seen_at: null, created_at: "2026-01-01T00:00:00Z", ...overrides };
}

function state(analyzers: Analyzer[], done = 3214, failed = 0): Analyzers {
  return {
    analyzers,
    progress: [
      { kind: "sound", done, failed, total: 4980 },
      { kind: "words", done: 0, failed: 0, total: 4980 },
    ],
  };
}

beforeEach(() => useLocale.setState({ locale: "en" }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AnalyzersSection", () => {
  it("shows how far the analysis is, in the numbers of the language", async () => {
    mockFetch({ "GET /api/analyzers": () => state([analyzer()], 3214, 2) });
    useLocale.setState({ locale: "de" });
    renderWithProviders(<AnalyzersSection />);
    expect(await screen.findByText("3.214 von 4.980 analysiert")).toBeTruthy();
    expect(screen.getByText("0 von 4.980 analysiert")).toBeTruthy();
    expect(screen.getByText("2 ließen sich nicht analysieren")).toBeTruthy();
    expect(screen.getByText("Online")).toBeTruthy();
  });

  it("shows no numbers before there is an analyzer", async () => {
    mockFetch({ "GET /api/analyzers": () => state([], 0) });
    renderWithProviders(<AnalyzersSection />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Add analyzer" })).toBeTruthy());
    expect(screen.queryByText(/of 4,980/)).toBeNull();
  });

  it("adds an analyzer and shows token and compose file once", async () => {
    let list: Analyzer[] = [];
    mockFetch({
      "GET /api/analyzers": () => state(list),
      "POST /api/analyzers": () => {
        list = [analyzer({ online: false })];
        return { ...list[0], token: "bn_secret" };
      },
    });
    renderWithProviders(<AnalyzersSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Add analyzer" }));
    expect(((await screen.findByLabelText("Token")) as HTMLInputElement).value).toBe("bn_secret");
    const file = screen.getByLabelText("compose.analyzer.yaml") as HTMLTextAreaElement;
    expect(file.value).toBe(analyzerComposeFile(window.location.origin, "bn_secret"));
    expect(file.value).toContain("ANALYZER_TOKEN: bn_secret");
    expect(await screen.findByText("Never connected")).toBeTruthy();
  });

  it("renames and removes", async () => {
    const calls: string[] = [];
    mockFetch({
      "GET /api/analyzers": () => state([analyzer()]),
      "PATCH /api/analyzers/1": (init) => {
        calls.push(`rename ${String(init?.body)}`);
        return analyzer({ name: "Attic" });
      },
      "DELETE /api/analyzers/1": () => {
        calls.push("remove");
        return new Response(null, { status: 204 });
      },
    });
    renderWithProviders(<AnalyzersSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Rename PC" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Analyzer name"), { target: { value: " Attic " } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls).toEqual(['rename {"name":"Attic"}']));
    fireEvent.click(screen.getByRole("button", { name: "Remove PC" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });
});

describe("AnalyzePrivateSetting", () => {
  it("is off until the user allows it", async () => {
    const bodies: unknown[] = [];
    const user = { id: 1, username: "ada", analyze_private: false } as Me;
    mockFetch({
      "PATCH /api/me": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { ...user, analyze_private: true };
      },
    });
    const { queryClient } = renderWithProviders(<AnalyzePrivateSetting user={user} />);
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(bodies).toEqual([{ analyze_private: true }]));
    await waitFor(() => expect(queryClient.getQueryData<Me>(["me"])?.analyze_private).toBe(true));
  });
});
