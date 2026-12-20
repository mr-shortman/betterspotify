import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { describe, expect, it } from "vitest";
import { SharePage } from "./SharePage";
import { extractYoutubeUrl } from "./extractYoutubeUrl";

describe("extractYoutubeUrl", () => {
  it("takes the first YouTube URL from url, then text, then title", () => {
    expect(extractYoutubeUrl({ url: "", text: "Check this https://youtu.be/dQw4w9WgXcQ.", title: "" })).toBe(
      "https://youtu.be/dQw4w9WgXcQ",
    );
    expect(extractYoutubeUrl({ url: "https://www.youtube.com/watch?v=x", text: "some text", title: "" })).toBe(
      "https://www.youtube.com/watch?v=x",
    );
    expect(extractYoutubeUrl({ url: "", text: "", title: "Check (https://music.youtube.com/watch?v=y)" })).toBe(
      "https://music.youtube.com/watch?v=y",
    );
    expect(extractYoutubeUrl({ url: "", text: "", title: "" })).toBeNull();
    expect(extractYoutubeUrl({ url: "no link", text: "no link", title: "no link" })).toBeNull();
  });
});

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return createElement(
    "div",
    null,
    createElement("div", { "data-testid": "location" }, location.pathname + location.search),
    createElement("div", { "data-testid": "navigation-type" }, navigationType),
  );
}

function renderShare(initialEntry: string) {
  return render(
    createElement(
      MemoryRouter,
      { initialEntries: [initialEntry] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/share", element: createElement(SharePage) }),
        createElement(Route, { path: "/import", element: createElement(LocationProbe) }),
      ),
    ),
  );
}

describe("SharePage", () => {
  it("navigates to /import with the extracted url (replace)", () => {
    renderShare("/share?text=Check%20this%20https://youtu.be/dQw4w9WgXcQ.");
    expect(screen.getByTestId("location").textContent).toBe("/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ");
    expect(screen.getByTestId("navigation-type").textContent).toBe("REPLACE");
  });

  it("shows a message and a link to /import when no YouTube link is found", () => {
    renderShare("/share?text=hello");
    expect(screen.getByText("No YouTube link found in the shared content.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open import" }).getAttribute("href")).toBe("/import");
  });
});