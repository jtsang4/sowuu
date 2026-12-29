import type { Context, Fields, ResourceContent, Values } from "./index.ts";

/** What a script gets. Everything else is as in any program: the present directory, files, and output. */
export interface ScriptCall extends Omit<Context, "log" | "resources"> {
  /** The options of the command line, checked against `input`. */
  input: Values;
  /** Where the skill is, for files that come with it, such as `join(skillDir, "assets/report.html")`. */
  skillDir: string;
  resources: Context["resources"] & {
    /**
     * Creates something that the user could have written, such as `sowuu://personal/note/plan`, or replaces
     * its text and fields. Other files that it has stay. Content that a source pulled is read-only.
     */
    write(uri: string, content: ResourceContent): Promise<{ uri: string }>;
  };
  /**
   * Runs an action, as `sowuu act` does. `target` is a resource, or a type for `create`. Prefer it to
   * writing a field such as `status`, because only an action can stop two agents from doing the same.
   */
  act(
    target: string,
    action: string,
    input?: Values,
  ): Promise<{
    uri: string;
    message: string | null;
    /** The server could not be asked, so another device may have been first. */
    tentative: boolean;
  }>;
  /** Credentials of the extension on this device. Never print them, because an agent reads the output. */
  secrets: { get(name: string): Promise<string | undefined> };
}

export interface ScriptDefinition {
  /** One sentence that says what it does. It is shown with `--help`. */
  description: string;
  /** Options. `limit: { type: "number" }` is written as `--limit 20`. */
  input?: Fields;
  /**
   * Print the result with `console.log`, and anything else with `console.error`. Throw an `Error` when it
   * fails. The command then prints the message and ends with 1.
   */
  run(call: ScriptCall): void | Promise<void>;
}

/** The default export of a script of a skill, which people and agents start with `sowuu run <file>`. */
export function defineScript(script: ScriptDefinition): ScriptDefinition {
  return script;
}
