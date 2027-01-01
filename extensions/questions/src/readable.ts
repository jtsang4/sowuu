// A question is read by somebody who has not seen the work, often on a small screen and between other things.

const WRONG: [RegExp, string][] = [
  [/\b(?:sowuu|https?|file):\/\/\S*|\bwww\.\S+/i, "an address"],
  // `and/or`, `5/6` and `1/2/2027` are none.
  [/(?<![\p{L}\d/:.~])(?:~|\.{1,2})?\/[\w.-]{2,}\S*|(?<![\p{L}\d.])~\/|\b[A-Z]:\\\S*/u, "a path"],
  [/(?<!\d)\/[\w.-]+\/[\w.-]+\S*|\b(?!\d+\/\d+\/\d+\b)[\w.-]+(?:\/[\w.-]+){2,}/, "a path"],
  [/\b[\w-]+\/[\w./-]*\.[a-z]\w{0,4}\b/i, "a path"],
  [
    /\b[\w-]+\.(?:tsx?|jsx?|mjs|py|rb|go|rs|sh|json|ya?ml|toml|svelte|css|sql)\b/i,
    "a file of a program",
  ],
  [/`[^`]*`?|(?:^|\s)--[a-z][\w-]*|\w\(\)|=>|[{}]|<\/?[a-z]+>/i, "code"],
  [/\b[a-z0-9]+_\w+\b|\b[a-z]{3,}[A-Z][a-z]+\w*/, "a name from code"],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/, "a number that only a program knows"],
];

/** What in a text only somebody understands who has seen the work, or null. */
export function foreign(text: string): { what: string; found: string } | null {
  for (const [pattern, what] of WRONG) {
    const found = pattern.exec(text)?.[0].trim();
    if (found) return { what, found };
  }
  return null;
}

export const LONGEST = { title: 160, choice: 60, otherwise: 240 };

interface Shown {
  title: string;
  choices?: string[];
  otherwise: string;
}

/** Everything that keeps somebody from understanding it, each with what to do about it. */
export function problemsOf({ title, choices = [], otherwise }: Shown): string[] {
  const parts: [name: string, text: string, longest: number][] = [
    ["title", title, LONGEST.title],
    ...choices.map((c): [string, string, number] => ["choices", c, LONGEST.choice]),
    ["otherwise", otherwise, LONGEST.otherwise],
  ];
  const problems = parts.flatMap(([name, text, longest]) => {
    const wrong = foreign(text);
    return [
      wrong &&
        `--${name} has ${wrong.what}: ${wrong.found}. Say in everyday words what it is. What one has to look at belongs in --about, and what the next agent needs in --next`,
      text.length > longest &&
        `--${name} has ${text.length} characters, and at most ${longest} can be read at a glance. The rest belongs in --text`,
    ].filter((problem) => typeof problem === "string");
  });
  if (choices.length > 4)
    problems.push(
      "There can be at most four --choices, and a comma begins another one. Ask for one decision at a time, and use --stdin for commas",
    );
  if (new Set(choices).size < choices.length) problems.push("Two of --choices are the same");
  return problems;
}

/** Two questions are the same if only punctuation, spaces, or capitals differ. */
export const plain = (title: string): string =>
  title.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
