/**
 * Typo-tolerant matching for the filters of the library (SPEC §6.6). Same rules as `fuzzy.py` of the server; both run
 * the cases of `shared/search-cases.json`, change them together. Costs count half typos.
 */

const TYPO = 2;
const SLIP = 1;
const JOINED = 1;
const INSIDE = 1;
const FILLER = 2;
const MISSED = 6;
const SPREAD = 2;
const CAREFUL_COST = TYPO;
const CAREFUL_LENGTH = 6;
const PREFIX_LENGTH = 5;
const INSIDE_LENGTH = 4;

const SOUND_PAIRS = new Set(
  ["ck", "cq", "kq", "cs", "sz", "iy", "vw", "fv", "dt", "bp", "mn", "ae", "ei", "ou"].flatMap((pair) => [
    pair,
    pair.charAt(1) + pair.charAt(0),
  ]),
);
const FILLERS = new Set(["and", "und", "the", "feat", "ft", "featuring", "official", "video", "audio", "lyrics"]);
const LETTERS: Record<string, string> = { ø: "o", ł: "l", đ: "d", æ: "ae", œ: "oe" };

type Cost = number | null;
type Text = string | null | undefined;

interface Field {
  name: string;
  compact: string;
  words: string[];
  joined: string[];
}

/** Without accents and case; everything that is not a letter or digit becomes one space. */
function normalizeName(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function toField(text: string): Field {
  const name = normalizeName(text);
  const words = name
    .replace(/[øłđæœ]/g, (letter) => LETTERS[letter] ?? letter)
    .replace(/ph/g, "f")
    .split(" ")
    .filter((word) => word !== "");
  const joined = words.slice(1).map((word, index) => (words[index] ?? "") + word);
  if (words.length > 2 && words.every((word) => word.length === 1)) joined.push(words.join(""));
  return { name, compact: words.join(""), words, joined };
}

function best(costs: Cost[]): Cost {
  return costs.reduce((least, cost) => (cost !== null && (least === null || cost < least) ? cost : least), null);
}

function digits(text: string): string {
  return text.replace(/\P{Nd}/gu, "");
}

function missingLetters(word: string, target: string): number {
  return [...new Set(word)].filter((letter) => !target.includes(letter)).length;
}

/** Cost of the typos between two texts, null above the limit. `slips`: doubled letters and letters that sound alike
 * cost less. With `prefix` the target may go on after the word. */
function typoCost(word: string, target: string, limit: number, prefix: boolean, slips = true): Cost {
  if (word.length - target.length > limit || (!prefix && target.length - word.length > limit)) return null;
  if (missingLetters(word, target) > limit) return null;
  const end = prefix ? target.slice(0, word.length + limit) : target;
  const step = (text: string, index: number) =>
    slips && index > 0 && text.charAt(index - 1) === text.charAt(index) ? SLIP : TYPO;

  let twoBack: number[] = [];
  let previous = [0];
  for (let j = 0; j < end.length; j++) previous.push((previous[j] ?? 0) + step(end, j));
  for (let i = 0; i < word.length; i++) {
    const a = word.charAt(i);
    const removed = step(word, i);
    const current = [(previous[0] ?? 0) + removed];
    for (let j = 0; j < end.length; j++) {
      const b = end.charAt(j);
      let value = previous[j] ?? 0;
      if (a !== b) {
        value += slips && SOUND_PAIRS.has(a + b) ? SLIP : TYPO;
        if (i > 0 && j > 0 && a === end.charAt(j - 1) && word.charAt(i - 1) === b) {
          value = Math.min(value, (twoBack[j - 1] ?? 0) + TYPO);
        }
      }
      current.push(Math.min(value, (previous[j + 1] ?? 0) + removed, (current[j] ?? 0) + step(end, j)));
    }
    if (Math.min(...current) > limit && Math.min(...previous) > limit) return null;
    twoBack = previous;
    previous = current;
  }
  const cost = prefix ? Math.min(...previous) : (previous[end.length] ?? 0);
  return cost <= limit ? cost : null;
}

/** Returns how far texts are from the search: 0 is best, null is no match. `careful` is for searches that already have
 * exact hits. */
export function fuzzyScorer(query: string, careful = false): (...texts: Text[]) => Cost {
  const search = toField(query);
  const { words } = search;
  const fillers = words.some((word) => !FILLERS.has(word)) ? FILLERS : new Set<string>();

  /** The cost a word may have. Numbers and very short words have to be right. */
  function limitOf(word: string): number {
    if (word.length <= 2 || /^\p{Nd}+$/u.test(word) || (careful && word.length < CAREFUL_LENGTH)) return 0;
    if (word.length === 3) return words.length > 1 ? TYPO : SLIP;
    if (word.length <= 6) return TYPO;
    return word.length <= 9 ? TYPO + SLIP : 2 * TYPO;
  }

  function wordCost(word: string, target: string): Cost {
    if (target.startsWith(word)) return 0;
    const limit = limitOf(word);
    if (limit === 0 || !digits(target).startsWith(digits(word))) return null;
    return typoCost(word, target, limit, word.length >= PREFIX_LENGTH);
  }

  function inField(word: string, field: Field): Cost {
    const single = best(field.words.map((target) => wordCost(word, target)));
    if (single !== null && single <= JOINED) return single;
    const inside = word.length >= (careful ? CAREFUL_LENGTH : INSIDE_LENGTH);
    if (inside && field.words.some((target) => target.includes(word))) return INSIDE;
    const joined = best(field.joined.map((target) => wordCost(word, target)));
    return joined === null ? single : best([single, joined + JOINED]);
  }

  /** The whole search against the whole text; also finds `Kid B` and `r.e.m`. */
  function whole(field: Field): Cost {
    if (search.compact === field.compact) return search.name === field.name ? 0 : JOINED;
    if ((careful && search.name.length < CAREFUL_LENGTH) || digits(search.name) !== digits(field.name)) return null;
    const typos = Math.max(1, Math.floor(search.name.length / 5));
    return typoCost(search.name, field.name, typos * TYPO, false, false);
  }

  /** Every searched word has to be somewhere in the texts; from three words on one may be missing. */
  function byWords(fields: Field[]): Cost {
    const costs = words.map((word) => best(fields.map((field) => inField(word, field))));
    let total = 0;
    let matched = 0;
    let missed = 0;
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      const cost = costs[i] ?? null;
      const next = words[i + 1];
      if (next !== undefined && (cost === null || (costs[i + 1] ?? null) === null)) {
        if (fields.some((field) => field.words.some((target) => target.startsWith(word + next)))) {
          total += JOINED;
          matched += 2;
          i++;
          continue;
        }
      }
      if (cost !== null) {
        total += cost;
        if (!fillers.has(word)) matched++;
      } else if (fillers.has(word)) {
        total += FILLER;
      } else {
        total += MISSED;
        missed++;
      }
    }
    return matched === 0 || missed > 1 || (missed === 1 && matched < 2) ? null : total;
  }

  return (...texts) => {
    if (search.compact.length < 3) return null;
    const fields = texts.filter((text): text is string => Boolean(text)).map(toField);
    const score = best([...fields.map(whole), byWords(fields)]);
    return score !== null && careful && score > CAREFUL_COST ? null : score;
  };
}

/** The items that match despite typos, in their order, without those much further away than the best one. */
export function fuzzyFilter<T>(items: readonly T[], query: string, texts: (item: T) => Text[]): T[] {
  const scorer = fuzzyScorer(query);
  const scores = items.map((item) => scorer(...texts(item)));
  const least = best(scores);
  if (least === null) return [];
  return items.filter((_, index) => {
    const score = scores[index] ?? null;
    return score !== null && score <= least + SPREAD;
  });
}
