// Moves the clock of every process started with it by the hours in the file $TEST_CLOCK.
import { readFileSync } from "node:fs";

const file = process.env.TEST_CLOCK;
const Real = Date;
let shift = 0;

// Read each time, because a test asks for the next check right after it moved the clock.
function now() {
  try {
    // While the test writes the file, it can be empty.
    const text = readFileSync(file, "utf8");
    if (text) shift = Number(text) * 3600_000;
  } catch {
    // The test is over, and this process ends too.
  }
  return Real.now() + shift;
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
