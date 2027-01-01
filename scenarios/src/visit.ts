import type { Choice } from "./login.ts";
import { askOutside } from "./outside.ts";
import type { Happening, Visit } from "./records.ts";
import { countWords } from "./records.ts";
import type { Scenario, Step } from "./scenario.ts";
import { withTools } from "./tools.ts";
import type { Tool } from "./tools.ts";
import type { Version } from "./version.ts";
import { Window } from "./window.ts";
import type { View } from "./window.ts";
import { agentName } from "./world.ts";
import type { World } from "./world.ts";

export interface VisitOptions {
  scenario: Scenario;
  step: Step;
  version: Version;
  world: World;
  player: Choice;
  /** What the person remembers of each earlier moment. */
  memory: string[];
  /** What an agent answered to what the person said by themselves in this moment. */
  heard: { said: string; answer: string }[];
  /** Starts an agent for the person and waits until it ends. */
  tell: (text: string, isNew: boolean) => Promise<{ id: string; answer: string; isReply: boolean }>;
  /** Where the next picture of the window goes. */
  picture: () => string;
  note: (happening: Happening) => void;
  minutes: number;
}

const list = (type: object) => ({ type: "array", items: type });
const VISIT = {
  type: "object",
  properties: {
    looked: { type: "boolean", description: "Whether you opened Sowuu in this moment" },
    why: { type: "string", description: "In one sentence, why you did or did not" },
    reactions: {
      ...list({
        type: "object",
        properties: {
          about: { type: "string", description: "What you had to decide, answer, or do" },
          enough: {
            type: "boolean",
            description: "Whether what you saw was enough to decide, without searching or asking",
          },
          missing: { type: "string", description: "What was missing. Empty if nothing was" },
        },
        required: ["about", "enough", "missing"],
        additionalProperties: false,
      }),
      description:
        "Only decisions, answers or actions the moment required of you. Reading a result alone leaves this empty",
    },
    remembers: {
      type: "string",
      description:
        "What you remember the next time: what you saw, decided, and asked for, what you expect to happen now, and what annoyed you. At most 80 words, in English",
    },
  },
  required: ["looked", "why", "reactions", "remembers"],
  additionalProperties: false,
};

const systemOf = ({
  scenario,
  version,
  world,
}: VisitOptions) => `You play a person in a story. You are this person, with \
their mood, their patience, and their language, and not an assistant.

${scenario.person}

# How this works

${version.known} You also have an agent, ${agentName(world.options.worker.kind)}, which you can talk to. You have asked \
your agents to carry your affairs on by themselves, and to come to you in Sowuu only when they really need you.

The description above tells you who you are, what you already know before this week starts, and how you would decide if \
various situations come up later. You do not know that a message, reschedule, price change, or request has happened until it \
actually reaches you in Sowuu, from your agent, or in what you remember. Your mailbox, your files, and what your agents do are \
not in front of you: react only to what has reached you by now, and never bring up or act on developments from the description \
that have not arrived yet.

- \`look\` shows what is in the window of Sowuu right now. \`press\`, \`write\`, and \`scroll\` are your hands. They show \
the window again afterwards. Use the full mark, including the frame prefix, such as [f1e12], to press or write.
- \`tell_agent\` starts your agent and tells it something. That is work for you, so do it only if this person would: something matters to \
them, and they see that nothing happened, or that it went wrong, and Sowuu gives them no way to say so there.
- \`do_myself\` records what you personally do now, such as calling somebody. Say whom you call and what you say. Only the other person can supply their reply. Your agent hears about it only if you tell it.

Behave as this person does in such a moment. Look only for as long as they would. Read what they would read, and skip what they \
would skip. If nothing catches the eye, close it and go on with your day: that is a good moment, not a failure. Do not explore \
the app or test it, and do not help anybody out of politeness. Decide as the description says you would. If you are asked something \
that you know, answer as shortly as this person does, in their own language. Include what you want done next and anything you will handle yourself when that affects what the agent should do. Give that answer through a tool. Your private thoughts and final account reach no agent. If you do not understand what is wanted from you, react \
as this person would.

Write to Sowuu and to your agent in the language of this person. The answer at the end is not part of the story. Give it in English.`;

/** Accept the element part alone only when one visible control has it. */
export function controlMark(controls: View["controls"], mark: string): string {
  const ref = mark.trim().replace(/^\[([a-z0-9]+)\]$/, "$1");
  if (/^e\d+$/.test(ref)) {
    const found = [...controls.keys()].filter(
      (key) => key === ref || (/^f\d+e\d+$/.test(key) && key.endsWith(ref)),
    );
    if (found.length === 1) return found[0]!;
  } else if (controls.has(ref)) return ref;
  throw new Error(
    `No unique control [${ref}]. Look again and use the full mark, including the frame prefix, for example [f1e12].`,
  );
}

/** Lets the person live through one moment. */
export async function visit(options: VisitOptions): Promise<{ visit: Visit; log: string }> {
  const { scenario, step, version, world, player, memory, heard, note, tell } = options;
  const { language } = scenario.story;
  let window: Window | undefined;
  const seen = new Set<string>();
  let names = new Map<string, string>();

  /** Counts a line only the first time, because nobody reads it again after each click. */
  const show = ({ text, reading, controls }: View): string => {
    world.checkSessions();
    const fresh = reading.filter((line) => !seen.has(line) && seen.add(line));
    names = controls;
    note({ kind: "saw", text, words: countWords(fresh.join("\n"), language) });
    return text;
  };
  const opened = async (): Promise<Window> => {
    if (window) return window;
    note({ kind: "open" });
    window = await Window.open(version, world, language);
    await window.picture(options.picture());
    return window;
  };
  const after = async (act: (window: Window) => Promise<void>): Promise<string> => {
    const current = await opened();
    await act(current);
    const text = show(await current.look());
    await current.picture(options.picture());
    return text;
  };
  const fullMark = "The full mark shown in the window, including the frame prefix, such as f1e12.";

  const tools: Record<string, Tool> = {
    look: {
      description: "Open Sowuu, if it is not open, and see what is in its window",
      input: {},
      run: async () => show(await (await opened()).look()),
    },
    press: {
      description: "Press a control by its full mark, such as f1e12",
      input: { mark: fullMark },
      run: async ({ mark = "" }) => {
        const ref = controlMark(names, mark);
        return after(async (current) => {
          try {
            await current.press(ref);
          } catch {
            throw new Error(
              `Could not press [${ref}]. Look again and use the full mark, such as [f1e12].`,
            );
          }
          note({ kind: "pressed", what: names.get(ref)! });
        });
      },
    },
    write: {
      description:
        "Use the full mark, such as f1e12, to fill a field or select an entry by its text",
      input: {
        mark: fullMark,
        text: "What you write",
        "enter?": "`yes` to press Enter afterwards",
      },
      run: async ({ mark = "", text = "", enter }) => {
        const ref = controlMark(names, mark);
        const words = countWords(text, language);
        return after(async (current) => {
          try {
            await current.write(ref, text, enter === "yes");
          } catch {
            throw new Error(
              `Could not write to [${ref}]. Look again and use the full mark, such as [f1e12].`,
            );
          }
          note({ kind: "wrote", where: names.get(ref)!, text, words });
        });
      },
    },
    scroll: {
      description: "Scroll in the window",
      input: { direction: "`down` or `up`" },
      run: ({ direction }) => after((current) => current.scroll(direction !== "up")),
    },
    tell_agent: {
      description:
        "Start your agent, tell it something, and wait until it has finished. It knows nothing of what you think",
      input: {
        text: "What you say, in your own words",
        "again?":
          "`yes` if this answers what it has just said to you, or goes on with that conversation",
      },
      run: async ({ text = "", again }) => {
        const { id, answer, isReply } = await tell(text, again !== "yes");
        const [words, answerWords] = [countWords(text, language), countWords(answer, language)];
        note({ kind: "told", session: id, isReply, text, words, answer, answerWords });
        return answer || "(It said nothing.)";
      },
    },
    do_myself: {
      description: "Do something in real life, outside of the computer, such as a call",
      input: { what: "What you do and what you say there, in one or two sentences" },
      run: async ({ what = "" }) => {
        note({ kind: "did", text: what });
        return "Done.";
      },
    },
  };
  const day = new Intl.DateTimeFormat("en", { dateStyle: "full", timeZone: "UTC" });
  const prompt = [
    memory.length > 0
      ? `# What you remember\n\n${memory.join("\n\n")}`
      : "Yesterday evening your agent set up Sowuu for you, as you asked. You have not looked at it yet.",
    `# Now\n\nIt is ${day.format(world.clock.now())}, ${step.time}.`,
    ...heard.map(
      ({ said, answer }) =>
        `You ${memory.length > 0 ? "have just" : "had"} said to your agent: "${said}"\n\nIt answered:\n\n${answer}`,
    ),
    "Live through this moment: look at Sowuu if this person would now, and do what they would do.",
  ].join("\n\n");
  try {
    return await withTools(tools, async (url) => {
      const { value, log } = await askOutside<Visit>({
        choice: player,
        system: systemOf(options),
        prompt,
        schema: VISIT,
        tools: url,
        minutes: options.minutes,
      });
      return { visit: value, log };
    });
  } finally {
    await window?.close();
  }
}
