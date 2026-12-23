/** The one input of the app: searches the library and YouTube Music and takes links. The text lives in the
 * address (`/search?q=`), so that back and reload keep it. */
import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { defineMessages, useT } from "../i18n";
import { IconButton } from "../ui/Button";

const messages = defineMessages({
  en: {
    label: "Search",
    placeholder: "Search or paste a link",
    describe: "Driving alone at night in the rain …",
    clear: "Clear search",
  },
  de: {
    label: "Suche",
    placeholder: "Suchen oder Link einfügen",
    describe: "Nachts allein im Regen Auto fahren …",
    clear: "Suche leeren",
  },
});

/** Typing pause before the search starts. */
const DEBOUNCE_MS = 200;

/** `bySound`: the text describes how the music sounds instead of naming it. */
export function searchPath(query: string, bySound = false): string {
  const params = new URLSearchParams({ ...(query !== "" && { q: query }), ...(bySound && { by: "sound" }) });
  return params.size === 0 ? "/search" : `/search?${params.toString()}`;
}

export function isBySound(params: URLSearchParams): boolean {
  return params.get("by") === "sound";
}

export function SearchField({ className = "" }: { className?: string }) {
  const t = useT(messages);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();
  const onSearch = pathname === "/search";
  const bySound = onSearch && isBySound(searchParams);
  const urlQuery = onSearch ? (searchParams.get("q") ?? "") : "";
  const [text, setText] = useState(urlQuery);
  const input = useRef<HTMLInputElement>(null);
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    setText(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    // Opening the search means typing, also when it was opened with the tab bar.
    if (onSearch && urlQuery === "") input.current?.focus({ preventScroll: true });
    // Only when the page opens: emptying the field must not take the focus back later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSearch]);

  useEffect(() => {
    if (text === urlQuery) return;
    const timer = window.setTimeout(() => {
      // The first letter on another page opens the search as a new step; more letters stay on that step.
      navigateRef.current(searchPath(text, bySound), { replace: onSearch });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text, urlQuery, onSearch, bySound]);

  return (
    <form
      role="search"
      className={`flex h-11.5 min-w-0 flex-1 items-center rounded-full bg-surface-raised pl-4.5 focus-within:outline-2 focus-within:outline-accent md:max-w-xl ${className}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (text !== urlQuery || !onSearch) navigate(searchPath(text, bySound), { replace: onSearch });
        input.current?.blur();
      }}
    >
      <Search size={20} aria-hidden="true" className="shrink-0" />
      <input
        id="search-input"
        ref={input}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={text}
        aria-label={t("label")}
        placeholder={t(bySound ? "describe" : "placeholder")}
        onChange={(event) => setText(event.target.value)}
        className="h-full min-w-0 flex-1 bg-transparent px-3 outline-none placeholder:text-text-muted"
      />
      {text !== "" && (
        <IconButton
          label={t("clear")}
          onClick={() => {
            setText("");
            input.current?.focus();
          }}
        >
          <X size={18} aria-hidden="true" />
        </IconButton>
      )}
    </form>
  );
}
