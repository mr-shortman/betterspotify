import { defineMessages, useT } from "../i18n";
import { scoreLevel } from "../lib/spotify";
import type { SpotifyCandidateSource } from "../lib/types";

const messages = defineMessages({
  en: {
    good: "Good",
    check: "Check",
    poor: "Poor",
    known: "Known match",
  },
  de: {
    good: "Gut",
    check: "Prüfen",
    poor: "Schlecht",
    known: "Bekannter Treffer",
  },
});

const levelClasses = {
  good: "text-accent",
  check: "text-warning",
  poor: "text-danger",
} as const;

interface ScoreBadgeProps {
  score: number;
  source?: SpotifyCandidateSource;
}

export function ScoreBadge({ score, source }: ScoreBadgeProps) {
  const t = useT(messages);
  const level = scoreLevel(score);
  const label = source === "known" ? t("known") : t(level);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-surface-hover px-2.5 py-0.5 text-xs font-medium ${levelClasses[level]}`}
    >
      <span>{score}</span>
      <span>{label}</span>
    </span>
  );
}
