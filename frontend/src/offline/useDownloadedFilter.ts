/** The chip "On this device" of a library list. Without a connection there is nothing else, so it is always on. */
import { useState } from "react";
import { useConnection } from "../lib/connection";

export function useDownloadedFilter(): { only: boolean; offline: boolean; toggle: () => void } {
  const [chosen, setChosen] = useState(false);
  const offline = !useConnection((state) => state.online);
  return { only: chosen || offline, offline, toggle: () => setChosen((value) => !value) };
}
