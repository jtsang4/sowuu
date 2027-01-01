import * as fs from "node:fs";
import { join } from "node:path";
import { stamp } from "./dates.ts";

/**
 * Puts a script into the computer of an invented person. Agents read what is behind a command that they do not know, so its
 * comments stay outside.
 */
export function copyInside(name: string, dir: string, extension = "mjs"): void {
  const text = fs.readFileSync(join(import.meta.dirname, `inside/${name}.${extension}`), "utf8");
  const code = text.replace(/^\s*\/\*\*[\s\S]*?\*\/\n|^\s*\/\/.*\n/gm, "");
  fs.writeFileSync(join(dir, `${name}.${extension}`), code);
}

/**
 * The time of an invented person. Node.js gets a shifted `Date`, `date` and Python a shifted answer, and agents are told.
 * A program keeps the offset with which it started, so whatever runs for longer has to start again after `set`.
 */
export class Clock {
  /** Milliseconds from the real time to the time in the story. */
  offset = 0;
  readonly #dir: string;

  /** `dir` gets the files that the programs load. */
  constructor(dir: string) {
    this.#dir = dir;
    fs.mkdirSync(join(dir, "python"), { recursive: true });
    copyInside("clock", dir);
    fs.writeFileSync(join(dir, "python/sitecustomize.py"), PYTHON);
    this.set(Date.now());
  }

  /** Makes it this time now. */
  set(time: number): void {
    this.offset = time - Date.now();
    fs.writeFileSync(join(this.#dir, "offset"), String(this.offset));
  }

  now = (): number => Date.now() + this.offset;

  env = (): Record<string, string> => ({
    TZ: "UTC",
    NODE_OPTIONS: `--import=${join(this.#dir, "clock.mjs")}`,
    PYTHONPATH: join(this.#dir, "python"),
  });

  /** A `date` for the PATH. With `-r`, `-j`, or `-v` the caller names a time, so the clock plays no part. */
  dateCommand = (): string => `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    +*) ;;
    -[rjfv]*|-*[rjfv]) exec /bin/date "$@" ;;
  esac
done
exec /bin/date -v"$(awk '{ printf "%+d", $1 / 1000 + 0.999 }' ${join(this.#dir, "offset")})"S "$@"
`;

  /** For the prompt of an agent, whose own program knows only the real date. */
  told = (): string => {
    const time = this.now();
    const day = new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(time);
    return (
      `The clock of this computer says ${day}, ${stamp(time).replace("T", ", ")}. ` +
      "If you were given another date, it comes from a cache and is wrong."
    );
  };
}

/** Classes in C cannot be changed, so `today` and `now` come from classes of their own. */
const PYTHON = `import datetime, os, time
with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "offset")) as f:
    _offset = float(f.read()) / 1000
_time, _date, _datetime = time.time, datetime.date, datetime.datetime
_localtime, _gmtime, _strftime = time.localtime, time.gmtime, time.strftime
time.time = lambda: _time() + _offset
time.localtime = lambda s=None: _localtime(time.time() if s is None else s)
time.gmtime = lambda s=None: _gmtime(time.time() if s is None else s)
time.strftime = lambda form, t=None: _strftime(form, time.localtime() if t is None else t)
class _Any(type):
    def __instancecheck__(cls, it): return isinstance(it, cls.__mro__[1])
    def __subclasscheck__(cls, it): return issubclass(it, cls.__mro__[1])
class date(_date, metaclass=_Any):
    @classmethod
    def today(cls): return cls.fromtimestamp(time.time())
class datetime_(_datetime, metaclass=_Any):
    @classmethod
    def now(cls, tz=None): return cls.fromtimestamp(time.time(), tz)
    @classmethod
    def today(cls): return cls.now()
    @classmethod
    def utcnow(cls): return cls.fromtimestamp(time.time(), datetime.timezone.utc).replace(tzinfo=None)
datetime_.__name__ = datetime_.__qualname__ = "datetime"
datetime.date, datetime.datetime = date, datetime_
`;
