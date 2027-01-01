// `ps`, `pgrep`, and `pkill` for an invented person. The real ones show every program of this computer with its arguments.
import { ask } from "./hub.mjs";

const [name, ...args] = process.argv.slice(2);
const { error, out = "", code = 1 } = await ask("/processes", { name, args });
if (error) console.error(error);
process.stdout.write(out, () => process.exit(code));
