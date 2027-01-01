// Moves the clock of every process started with it by the hours in the file $TEST_CLOCK.
import { readFileSync } from "node:fs";

const file = process.env.TEST_CLOCK;
const Real = Date;
let readAt = 0;
let shift = 0;

function now() {
  const real = Real.now();
  if (real - readAt > 50) {
    readAt = real;
    try {
      shift = Number(readFileSync(file, "utf8")) * 3600_000;
    } catch {
      shift = 0;
    }
  }
  return real + shift;
}

if (file) {
  globalThis.Date = class Date extends Real {
    constructor(...args) {
      if (args.length > 0) super(...args);
      else super(now());
    }
    static now() {
      return now();
    }
  };
}
