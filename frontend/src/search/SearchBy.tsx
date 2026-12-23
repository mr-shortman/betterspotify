/** Switch between searching for names and for how the music sounds. It is part of the address, like the text. */
import { AudioLines, Type } from "lucide-react";
import { useNavigate } from "react-router";
import { defineMessages, useT } from "../i18n";
import { Chips } from "../ui/Chips";
import { searchPath } from "./SearchField";

const messages = defineMessages({
  en: { label: "Search by", name: "By name", sound: "By sound" },
  de: { label: "Suchen nach", name: "Nach Namen", sound: "Nach Klang" },
});

export function SearchBy({ query, bySound }: { query: string; bySound: boolean }) {
  const t = useT(messages);
  const navigate = useNavigate();
  return (
    <Chips
      label={t("label")}
      value={bySound ? "sound" : "name"}
      onChange={(value) => navigate(searchPath(query, value === "sound"), { replace: true })}
      options={[
        { value: "name", label: t("name"), icon: <Type size={16} aria-hidden="true" /> },
        { value: "sound", label: t("sound"), icon: <AudioLines size={16} aria-hidden="true" /> },
      ]}
    />
  );
}
