import type { Action, Context, Creation, Field, Fields, Json, ResourceContent } from "./index.ts";

type ValueOf<F extends Field> = F extends { options: readonly (infer Option)[] }
  ? Option
  : { [Type in F["type"]]: Type extends keyof Special ? Special[Type] : string }[F["type"]];
interface Special {
  number: number;
  boolean: boolean;
  list: string[];
}

/** The values that fit a description. What is neither required nor has a default can be missing. */
export type InputOf<F extends Fields> = {
  [Name in keyof F]:
    | ValueOf<F[Name]>
    | (F[Name] extends { required: true } | { default: Json } ? never : undefined);
};

/** What `create` and `update` did. */
export interface Outcome {
  uri: string;
  /** The directory of the resource. */
  dir: string;
  message: string | null;
  /** The server could not be asked, so another device may have been first. */
  tentative: boolean;
}

/** What a script gets. Everything else is as in any program: the present directory, files, and output. */
export interface ScriptCall<F extends Fields = Fields> extends Omit<Context, "log" | "resources"> {
  /** A directory shared by this extension's collector and scripts on this device. It never syncs. */
  localDir(): Promise<string>;
  /** The options of the command line, checked against `input`. */
  input: InputOf<F>;
  /** Where the skill is, for files that come with it, such as `join(skillDir, "assets/report.html")`. */
  skillDir: string;
  resources: Context["resources"] & {
    /** Makes a new resource of a type that belongs to the extension. Sowuu chooses the ID. */
    create(
      type: string,
      creation: Creation,
      input?: Record<string, Json | undefined>,
    ): Promise<Outcome>;
    /**
     * Changes a resource that belongs to the extension, by the rules of an action. When somebody else
     * changes it meanwhile, the action runs again on the result, and can then refuse.
     */
    update(uri: string, action: Action, input?: Record<string, Json | undefined>): Promise<Outcome>;
    /**
     * Writes any content that the user could have written, such as `sowuu://personal/note/plan`. It replaces
     * text and fields, and other files stay. Content that a source pulled is read-only, and that of
     * another extension is for its own scripts.
     */
    write(uri: string, content: ResourceContent): Promise<{ uri: string; dir: string }>;
  };
  /** Credentials of the extension on this device. Never print them, because an agent reads the output. */
  secrets: { get(name: string): Promise<string | undefined> };
}

export interface ScriptDefinition<F extends Fields = Fields> {
  /** One sentence that says what it does. It is shown with `--help`. */
  description: string;
  /** Runs unattended even when started by hand. Changes to the page for agents wait for review. */
  background?: boolean;
  /** Options. `limit: { type: "number" }` is written as `--limit 20`. */
  input?: F;
  /**
   * Return what `create` or `update` gave, and Sowuu prints it. Print anything else with `console.log`, and
   * what is not the result with `console.error`. Throw an `Error` when it fails. The command then prints
   * the message and ends with 1.
   */
  run(call: ScriptCall<F>): void | Outcome | Promise<void | Outcome>;
}

/** The default export of a script of a skill, which people and agents start with `sowuu run <file>`. */
export function defineScript<const F extends Fields>(
  script: ScriptDefinition<F>,
): ScriptDefinition<F> {
  return script;
}
