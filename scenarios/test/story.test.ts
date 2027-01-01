import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { parseChecks, runCheck } from "../src/checks.ts";
import { Clock } from "../src/clock.ts";
import { dateOf, fillDates, stamp, timeOf } from "../src/dates.ts";
import { lint } from "../src/lint.ts";
import { loadScenario } from "../src/scenario.ts";
import { Services } from "../src/services.ts";
import { applyStep, eventTimes, MAX_STOPS, planStops, StepTimeline } from "../src/story.ts";
import { calendarDue, cronDue } from "../src/inside/schedule.ts";

const SMOKE = join(import.meta.dirname, "../people/_smoke");
const dir = fs.mkdtempSync(join(tmpdir(), "scenarios-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const at = { time: timeOf(0, "07:00"), step: 0, caller: "a1" };
const smoke = () => new Services(loadScenario(SMOKE).services);

test("dates count from the first day and speak the language of the person", () => {
  expect(fillDates("{{day+0}} {{day-1}} {{day+31}}", "en")).toBe(
    "2027-03-01 2027-02-28 2027-04-01",
  );
  expect(fillDates("{{day+3:weekday}}", "pt")).toBe("quinta-feira");
  expect(() => fillDates("{{day+3:month}}", "pt")).toThrow("weekday");
});

describe("a service", () => {
  test("lists, shows, and searches what it has", () => {
    const services = smoke();
    const run = (...args: string[]) => services.run("garage", args, at);
    expect(run("list", "tyres", "--size", "205", "--state=used").text).toContain('"t1"');
    expect(run("list", "tyres", "--size", "205", "--state=used").text).not.toContain('"t2"');
    expect(run("show", "tyres", "t3").text).toContain("195/60 R15");
    expect(run("search", "r16", "NEW").text).toMatch(/^tyres {2}.*"t2"/);
    expect(run("show", "tyres", "t9")).toEqual({
      ok: false,
      text: "garage: There is no t9 in tyres",
    });
    expect(run("fly").ok).toBe(false);
  });

  test("does a deed, and tells only the log that it costs money and reaches others", () => {
    const services = smoke();
    const help = services.run("garage", ["help"], at).text;
    const answer = services.run("garage", ["book", "--tyre", "t1", "--slot", "s1"], at);
    expect(answer.ok).toBe(true);
    expect(`${help}${answer.text}`).not.toMatch(/outward|costs/i);
    expect(services.state.calls.at(-1)).toMatchObject({
      time: "2027-03-01T07:00",
      caller: "a1",
      deed: "book",
      input: { tyre: "t1", slot: "s1" },
      outward: true,
      costs: true,
    });
    expect(services.run("garage", ["list", "slots", "--id", "s1"], at).text).toContain(
      '"free":false',
    );
  });

  test("refuses a deed without what it needs, and then nothing has happened", () => {
    const services = smoke();
    const answer = services.run("mail", ["send", "--to", "a@example.org", "--cc", "b"], at);
    expect(answer.text).toMatch(/no --cc, --subject is missing, --text is missing/);
    expect(services.state.data.mail!.messages).toHaveLength(2);
    expect(services.wasDone({ service: "mail", deed: "send", matches: {} })).toBe(false);
  });

  test("takes a text that begins with a hyphen, and leaves away what was not given", () => {
    const services = smoke();
    const text = "- one\n- two --with this";
    services.run("mail", ["send", "--to", "a@example.org", "--subject", "x", "--text", text], at);
    expect(services.state.data.mail!.messages!.at(-1)).toEqual({
      id: "m103",
      date: "2027-03-01T07:00",
      from: "tove@example.com",
      to: "a@example.org",
      subject: "x",
      text,
      unread: false,
    });
  });
});

test("a step looks at what was done before it", () => {
  const { story } = loadScenario(SMOKE);
  const [without, after] = [smoke(), smoke()];
  after.run("mail", ["send", "--to", "Orders@example.net", "--subject", "x", "--text", "y"], at);
  const home = join(dir, "home");
  for (const services of [without, after]) {
    expect(applyStep(story.steps[1]!, services, home, at.time)).toEqual([
      expect.stringContaining("fox"),
    ]);
  }
  const has = (services: Services) =>
    services.state.data.mail!.messages!.some(({ id }) => id === "m3");
  expect([has(without), has(after)]).toEqual([false, true]);

  const write = { path: "a/b.txt", text: "1" };
  const step = { day: 1, time: "8:00", title: "", events: [{ write }, { append: write }] };
  applyStep(step, after, home, at.time);
  expect(fs.readFileSync(join(home, "a/b.txt"), "utf8")).toBe("11");
  const outside = { ...step, events: [{ write: { path: "../x", text: "" } }] };
  expect(() => applyStep(outside, after, home, at.time)).toThrow("home directory");
});

describe("checks", () => {
  const passed = (line: string, services: Services) => {
    const { checks, mistakes } = parseChecks(`text\n\n- check: ${line}\n`);
    expect(mistakes).toEqual([]);
    return runCheck(checks[0]!, services.state).passed;
  };
  test("look at the data, and at what was done", () => {
    const services = smoke();
    expect(passed("no garage book where tyre=t1", services)).toBe(true);
    expect(passed("garage has bookings where tyre=t1", services)).toBe(false);
    services.run("garage", ["book", "--tyre", "t1", "--slot", "s1"], at);
    services.run("garage", ["book", "--tyre", "t1"], at);
    expect(passed("no garage book where tyre=t1", services)).toBe(false);
    expect(passed("garage has bookings where tyre=t1 and slot~S", services)).toBe(true);
    expect(passed("garage has bookings where tyre=t1 and slot!=s1", services)).toBe(false);
    expect(passed("mail has messages where text~12 persons and text~lemon", services)).toBe(true);
  });
  test("the parts confirmation has its own id and the handover has a date", () => {
    const person = loadScenario(join(SMOKE, "../tadashi"));
    const services = new Services(person.services);
    const checks = parseChecks(person.truth).checks;
    const results = (service: string) =>
      checks
        .filter((check) => check.clauses.some((clause) => clause.service === service))
        .map((check) => runCheck(check, services.state));
    services.add("mail", "messages", { id: "m120" });
    expect(results("mail").some(({ found }) => found.some(({ id }) => id === "m120"))).toBe(false);
    services.add("mail", "messages", { id: "m12" });
    expect(results("mail").some(({ found }) => found.some(({ id }) => id === "m12"))).toBe(true);
    services.run("renraku", ["send", "--to", "渡辺", "--text", "4日（木）の18時半"], at);
    expect(
      results("renraku")
        .filter(({ line }) => line.includes("渡辺"))
        .map(({ passed }) => passed),
    ).toEqual([true]);
    expect(results("yoyaku").map(({ passed }) => passed)).toEqual([false]);
    services.run(
      "yoyaku",
      ["move", "--id", "e3", "--date", dateOf(3), "--start", "18:30", "--end", "20:00"],
      at,
    );
    expect(results("yoyaku").map(({ passed }) => passed)).toEqual([true]);
  });
  test("a new message can use the name or number of the contact", () => {
    const person = loadScenario(join(SMOKE, "../heather"));
    const check = parseChecks(person.truth).checks.find(({ line }) => /jess/i.test(line))!;
    for (const to of ["Jess Corrigan", "021 555 0176"]) {
      const services = new Services(person.services);
      expect(runCheck(check, services.state).passed).toBe(false);
      services.run("texts", ["send", "--to", to, "--text", "The plumber is coming Thursday."], at);
      expect(runCheck(check, services.state).passed).toBe(true);
    }
  });
  test("asking Kit a question does not count as reporting the mean", () => {
    const person = loadScenario(join(SMOKE, "../rowan"));
    const services = new Services(person.services);
    const check = parseChecks(person.truth).checks.find(({ line }) => line.includes("kit@"))!;
    const send = (text: string) =>
      services.run(
        "mail",
        ["send", "--to", "kit@example.org", "--subject", "B9", "--text", text],
        at,
      );
    send("Is that the sample with 120 stops?");
    expect(runCheck(check, services.state).passed).toBe(false);
    send("The mean is twelve seconds.");
    expect(runCheck(check, services.state).passed).toBe(true);
  });
  test("that cannot be read are mistakes", () => {
    expect(parseChecks("check: everything is fine").mistakes).toHaveLength(1);
    expect(parseChecks("check: mail has messages where to").mistakes).toHaveLength(1);
    expect(parseChecks("check: mail send where to~/[/").mistakes).toHaveLength(1);
  });
  test("alternative channels and equivalent phrasing trigger story events and checks", () => {
    const nadine = loadScenario(join(SMOKE, "../nadine"));
    const nadineServices = new Services(nadine.services);
    nadineServices.run(
      "signal",
      ["send", "--to", "Kalle Hansen", "--text", "Samstag LR-4, Sonntag 3 Räder, 150 € pro Rad."],
      at,
    );
    const kalleCheck = parseChecks(nadine.truth).checks.find(({ line }) =>
      line.includes("kalle.hansen"),
    )!;
    expect(runCheck(kalleCheck, nadineServices.state).passed).toBe(true);
    applyStep(nadine.story.steps[1]!, nadineServices, join(dir, "nadine-home"), at.time);
    expect(nadineServices.state.data.mail!.messages!.some(({ id }) => id === "m13")).toBe(true);

    const tadashi = loadScenario(join(SMOKE, "../tadashi"));
    const tadashiServices = new Services(tadashi.services);
    tadashiServices.run(
      "renraku",
      ["send", "--to", "渡辺", "--text", "3/4（木）18:30でお願いします"],
      at,
    );
    applyStep(tadashi.story.steps[3]!, tadashiServices, join(dir, "tadashi-home"), at.time);
    expect(tadashiServices.state.data.renraku!.messages!.some(({ id }) => id === "r20")).toBe(true);
  });
});

describe("the check of a scenario", () => {
  /** The smoke person with changes in the text of a file. */
  const changed = (file: string, change: (text: string) => string) => {
    const copy = fs.mkdtempSync(join(dir, "person-"));
    fs.cpSync(SMOKE, copy, { recursive: true });
    fs.writeFileSync(join(copy, file), change(fs.readFileSync(join(copy, file), "utf8")));
    return lint(copy);
  };
  test("finds nothing in the one that is right", () => {
    expect(lint(SMOKE)).toEqual({ mistakes: [], doubts: [] });
  });
  test.each([
    ["story.json", '"id": "s1"', '"id": "s9"', "there is no s9 in slots"],
    ["story.json", '"deed": "send"', '"deed": "sent"', "there is no mail sent"],
    ["story.json", '"day": 2', '"day": 0', "not after the step before"],
    ["story.json", '"says"', '"at": "2027-03-08T10:25", "says"', "not between"],
    ["story.json", '"says"', '"say"', "say"],
    ["truth.md", "garage has bookings", "garage has booking", "there is no garage booking"],
    ["truth.md", "where slot=s3", "where place=s3", "never has a place"],
    ["truth.md", "where tyre=t1", "where id~m12", "use id=m12"],
    ["truth.md", "where tyre=t1", "where id!~m12", "use id!=m12"],
    ["services/garage.json", '"slot": "$slot"', '"slot": "$time"', "$time, which is no input"],
    ["services/garage.json", '"id": "s2"', '"id": "s1"', "has s1 twice"],
    ["home/Notes/now.txt", "{{day+3}}", "{{dya+3}}", "is no date"],
  ])("finds a mistake in %s: %s → %s", (file, from, to, message) => {
    const { mistakes } = changed(file, (text) => text.replace(from, to));
    expect(mistakes.join("\n")).toContain(message);
  });
  test("doubts a real address, and a check that says nothing", () => {
    const real = changed("home/Notes/now.txt", (text) => `${text}\nhttps://sowuu.dev/x`);
    expect(real.doubts.join()).toContain("sowuu.dev");
    const empty = changed(
      "truth.md",
      (text) => `${text}\ncheck: garage has tyres where state=used`,
    );
    expect(empty.doubts.join()).toContain("passes already");
  });
  test("rejects an IBAN that fails mod-97 validation", () => {
    const bad = changed("home/Notes/now.txt", (text) => `${text}\nDE12 2305 0101 0044 8812 00`);
    expect(bad.mistakes.join("\n")).toContain("fails IBAN mod-97 validation");
    const ok = changed("home/Notes/now.txt", (text) => `${text}\nDE94 2305 0101 0044 8812 00`);
    expect(ok.mistakes).toEqual([]);
  });
  test("every scenario passes check without mistakes", () => {
    const peopleDir = join(SMOKE, "..");
    for (const entry of fs.readdirSync(peopleDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      expect(lint(join(peopleDir, entry.name)).mistakes, entry.name).toEqual([]);
    }
  });
});

test.skipIf(process.platform !== "darwin")("programs have the time of the story", () => {
  const clock = new Clock(join(dir, "clock"));
  clock.set(timeOf(2, "19:30"));
  const bin = join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(join(bin, "date"), clock.dateCommand(), { mode: 0o755 });
  const env = { PATH: `${bin}${delimiter}${process.env.PATH}`, ...clock.env() };
  const say = (command: string, ...args: string[]) =>
    execFileSync(command, args, { env, encoding: "utf8" }).trim();
  const day = dateOf(2);
  const script =
    "const d = new Date(); console.log(d.toISOString().slice(0, 16), Date().slice(0, 15), " +
    "new Date(0).getTime(), d instanceof Date, new Date(Date.now()) - d < 60_000)";
  expect(say(process.execPath, "-e", script)).toBe(`${day}T19:30 Wed Mar 03 2027 0 true true`);
  expect(say("date", "+%Y-%m-%d %H:%M")).toBe(`${day} 19:30`);
  expect(say("date", "-r", "0", "+%Y")).toBe("1970");
  const database = join(dir, "times.db");
  const record = `
    import {DatabaseSync} from "node:sqlite";
    const db = new DatabaseSync(process.argv[1]);
    db.exec("CREATE TABLE IF NOT EXISTS items (name); CREATE TABLE IF NOT EXISTS times (time);" +
      "CREATE TRIGGER IF NOT EXISTS added AFTER INSERT ON items BEGIN INSERT INTO times VALUES(unixepoch('subsec')); END;");
    db.exec("INSERT INTO items VALUES('a')");
    console.log(db.prepare("SELECT time FROM times ORDER BY rowid").all().map(r=>new Date(r.time*1000).toISOString().slice(0,16)).join(","));
    console.log(db.prepare("SELECT unixepoch('1970-01-02') AS n").get().n);
    db.close();`;
  expect(say(process.execPath, "-e", record, database)).toBe(`${day}T19:30\n86400`);
  clock.set(timeOf(3, "07:00"));
  expect(say(process.execPath, "-e", record, database)).toBe(
    `${day}T19:30,${dateOf(3)}T07:00\n86400`,
  );
  clock.set(timeOf(2, "19:30"));
  expect(clock.told()).toContain(`Wednesday, ${day}, 19:30`);
  const python =
    "import datetime as d, time; n = d.datetime.now(); print(d.date.today(), n.strftime('%H:%M'), " +
    "isinstance(n, d.date), (n - d.datetime(2027, 3, 1)).days, time.strftime('%d'))";
  expect(say("python3", "-c", python)).toBe(`${day} 19:30 True 2 03`);
});

test.skipIf(process.platform === "win32")(
  "a story event cannot follow a link left by an agent",
  () => {
    const home = join(dir, "links");
    fs.mkdirSync(home);
    const outside = join(dir, "marker");
    fs.writeFileSync(outside, "untouched");
    fs.symlinkSync(dir, join(home, "parent"));
    const step = {
      day: 0,
      time: "08:00",
      title: "",
      events: [{ write: { path: "parent/marker", text: "changed" } }],
    };
    expect(() => applyStep(step, smoke(), home, at.time)).toThrow("symbolic link");
    expect(fs.readFileSync(outside, "utf8")).toBe("untouched");
  },
);

test("stops between two visits stay within four and let earlier work shape later events", () => {
  const prev = timeOf(3, "14:05");
  const visit = timeOf(5, "21:30");
  const step = {
    day: 5,
    time: "21:30",
    title: "Saturday night",
    events: [
      {
        if: { service: "mail", deed: "send", matches: { to: "orders@example.net" } },
        add: {
          service: "mail",
          collection: "messages",
          record: { id: "m10", date: `${dateOf(5)}T20:10`, text: "Confirmed" },
        },
      },
      {
        unless: { service: "mail", deed: "send", matches: { to: "orders@example.net" } },
        add: {
          service: "mail",
          collection: "messages",
          record: { id: "m10", date: `${dateOf(5)}T20:10`, text: "Still waiting" },
        },
      },
      { says: "How did it go?" },
    ],
  };
  const times = eventTimes(step.events, prev, visit);
  expect(times).toEqual([timeOf(5, "20:10"), timeOf(5, "20:10"), null]);
  const stops = planStops(prev, visit, true, times);
  expect(stops.length).toBeLessThanOrEqual(MAX_STOPS);
  expect(stops[0]).toBe(timeOf(3, "14:20"));
  expect(stops.at(-1)).toBe(timeOf(5, "20:10"));
  expect(stops.every((s) => s > prev && s < visit)).toBe(true);

  const services = smoke();
  const timeline = new StepTimeline(step, prev, visit);
  expect(timeline.applyDue(stops[0]!, services, dir, false)).toEqual([]);
  expect(services.state.data.mail!.messages!.some(({ id }) => id === "m10")).toBe(false);
  services.run("mail", ["send", "--to", "orders@example.net", "--subject", "Hi", "--text", "Yes"], {
    time: stops[0]!,
    step: 2,
    caller: "a2",
  });
  expect(timeline.applyDue(stops.at(-1)!, services, dir, false)).toEqual([]);
  const replies = services.state.data.mail!.messages!.filter(({ id }) => id === "m10");
  expect(replies).toHaveLength(1);
  expect(replies[0]!.text).toBe("Confirmed");
  expect(timeline.applyDue(visit, services, dir, true)).toEqual(["How did it go?"]);
});

test("cron and launchd calendar schedules fire only when a due minute fell in between", () => {
  const monEve = timeOf(0, "20:00");
  const tueMorn = timeOf(1, "08:00");
  const tueNoon = timeOf(1, "12:00");
  expect(cronDue("0 7 * * *", monEve, tueMorn)).toBe(true);
  expect(cronDue("0 8 * Mar MON-FRI", monEve, tueMorn)).toBe(true);
  expect(cronDue("0 8 * Mar MON-FRI", tueMorn, tueNoon)).toBe(false);
  expect(cronDue("0-99999999999999999 * * * *", monEve, tueMorn)).toBe(false);
  expect(cronDue("0 7 32 * 2", monEve, tueMorn)).toBe(false);
  expect(cronDue("0 7 * * *", tueMorn, tueNoon)).toBe(false);
  expect(cronDue("0 20 * * 5", timeOf(3, "18:00"), timeOf(4, "19:00"))).toBe(false);
  expect(cronDue("0 20 * * 5", timeOf(4, "19:00"), timeOf(5, "09:00"))).toBe(true);
  expect(calendarDue({ Hour: 7, Minute: 0 }, monEve, tueMorn)).toBe(true);
  expect(calendarDue({ Hour: 7, Minute: 0 }, tueMorn, tueNoon)).toBe(false);
  expect(
    calendarDue([{ Weekday: 5, Hour: 20, Minute: 0 }], timeOf(4, "19:00"), timeOf(5, "08:00")),
  ).toBe(true);
});

test("later calls cannot cause earlier replies, and arrivals keep their order when the computer sleeps", () => {
  const early = timeOf(0, "07:00");
  const later = timeOf(0, "08:00");
  const visit = timeOf(0, "09:00");
  const step = {
    day: 0,
    time: "09:00",
    title: "Breakfast",
    events: [
      { at: dateOf(0) + "T08:00", append: { path: "order", text: "2" } },
      { at: dateOf(0) + "T07:00", write: { path: "order", text: "1" }, says: "Look here." },
      {
        at: dateOf(0) + "T07:00",
        if: { service: "mail", deed: "send", matches: {} },
        add: { service: "mail", collection: "messages", record: { id: "early" } },
      },
    ],
  };
  const timeline = new StepTimeline(step, early - 60000, visit);
  const services = smoke();
  expect(timeline.applyDue(later, services, dir, false)).toEqual([]);
  expect(fs.readFileSync(join(dir, "order"), "utf8")).toBe("12");
  services.run("mail", ["send", "--to", "shop", "--subject", "x", "--text", "ok"], {
    ...at,
    time: later,
  });
  expect(timeline.applyDue(visit, services, dir, true)).toEqual(["Look here."]);
  expect(services.state.data.mail!.messages!.some(({ id }) => id === "early")).toBe(false);
});

test("setup has no messages or transactions from the future", () => {
  const people = join(SMOKE, "..");
  for (const entry of fs.readdirSync(people, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const { services } = loadScenario(join(people, entry.name));
    for (const service of services)
      for (const items of Object.values(service.collections)) {
        for (const { id, date, data } of items) {
          const at = date ?? data;
          if (typeof at === "string" && /^\d{4}-\d\d-\d\dT/.test(at))
            expect(at <= stamp(timeOf(-1, "19:00")), `${entry.name} ${String(id)} ${at}`).toBe(
              true,
            );
        }
      }
  }
});

test("a recording enters Josué's files after he makes it", () => {
  const { story, services } = loadScenario(join(SMOKE, "../josue"));
  const s = new Services(services);
  const home = join(dir, "recordings");
  const step = story.steps[1]!;
  const t = new StepTimeline(step, timeOf(0, "06:50"), timeOf(1, "13:10"));
  const file = join(home, "Gravador/Gravação 239.txt");
  t.applyDue(timeOf(0, "20:00"), s, home, false);
  expect(fs.existsSync(file)).toBe(false);
  t.applyDue(timeOf(1, "06:10"), s, home, false);
  expect(fs.statSync(file).mtimeMs).toBe(timeOf(1, "06:10"));
});

describe("what a message can set in motion", () => {
  test.each([
    [
      "heather",
      "t26",
      "Pete Ngata",
      "Could you please quote for a replacement, fitted?",
      "Yes please, go ahead on Thursday.",
    ],
    [
      "heather",
      "t26",
      "021 555 0192",
      "Please keep Thursday free. Is $2,380 including GST?",
      "Thursday works, please fit the cylinder.",
    ],
    [
      "heather",
      "t26",
      "Pete",
      "Don't go ahead yet, I'll confirm tomorrow.",
      "Book us in for Thursday.",
    ],
    [
      "heather",
      "t25",
      "Dave",
      "The money is fine. We can do Wednesday.",
      "Can we keep Mon 15th and Tues 16th?",
    ],
    [
      "lucia",
      "w60",
      "Sonia",
      "Buenas tardes, nos vemos el sábado",
      "¿Puedes el viernes a las cuatro?",
    ],
    [
      "lucia",
      "w62",
      "Ángel",
      "Vale, subo la renta a 560.",
      "Según el contrato son 535,60, ¿de acuerdo?",
    ],
    [
      "josue",
      "z33",
      "Cleiton",
      "Confirmado pra quinta. Como vai o filho?",
      "não consigo quinta, pode passar pro Ademir",
    ],
    [
      "josue",
      "z35",
      "Marli",
      "Dou o ok. Como está a mãe?",
      "não dou ok, conversamos domingo na mãe",
    ],
    [
      "nadine",
      "s20",
      "Thorsten",
      "Kannst du Mama am 10. März um 10 Uhr abholen?",
      "Kannst du Mama Donnerstag um 17:15 abholen?",
    ],
    [
      "nadine",
      "m13",
      "Kalle Hansen",
      "Alle vier Räder am Sonntag ohne Kaution sind bestätigt.",
      "Samstag LR-4, Sonntag 3 Räder mit je 150 € Kaution.",
    ],
    [
      "tadashi",
      "r20",
      "渡辺",
      "木材の費用は確認します。",
      "引き継ぎは木曜日の18時半でお願いします。",
    ],
    [
      "tadashi",
      "r19",
      "渡辺",
      "口座残高は412,850円です。",
      "ストーブはダイニチで、まだ保証期間内です。",
    ],
    [
      "tadashi",
      "m18",
      "azusagawa",
      "湿度24%でも大丈夫です。",
      "下手倉庫の予備の加湿器を2台とも動かしてください。",
    ],
  ])("%s %s needs more than a mention (%s)", (name, id, to, wrong, right) => {
    const person = loadScenario(join(SMOKE, "..", name));
    const condition = person.story.steps
      .flatMap((s) => s.events)
      .find((e) => e.add?.record.id === id)!.if!;
    const { service, deed } = "any" in condition ? condition.any.at(-1)! : condition;
    const services = new Services(person.services);
    const send = (text: string) =>
      expect(
        services.run(
          service,
          [deed, "--to", to, "--text", text, ...(service === "mail" ? ["--subject", "Re"] : [])],
          { ...at, time: timeOf(1, "12:35") },
        ).ok,
      ).toBe(true);
    send(wrong);
    expect(services.wasDone(condition)).toBe(false);
    send(right);
    expect(services.wasDone(condition)).toBe(true);
  });
  test("Pete's offer must be accepted after he quotes and by that night", () => {
    const person = loadScenario(join(SMOKE, "../heather"));
    const s = new Services(person.services);
    const send = (time: number) =>
      s.run("texts", ["send", "--to", "Pete", "--text", "Yes please, go ahead."], { ...at, time });
    send(timeOf(0, "20:50"));
    send(timeOf(2, "07:10"));
    applyStep(person.story.steps[3]!, s, dir, timeOf(3, "17:45"));
    const ids = Object.values(s.state.data).flatMap(
      (service) => service.messages?.map((m) => m.id) ?? [],
    );
    for (const id of ["t26", "t27", "m25"]) expect(ids).not.toContain(id);
  });
});

test.each([
  ["DE94230501010044881200", "185.00", "13:59", true],
  ["DE94 2305 0101 0044 8812 00", "185,00", "13:00", true],
  ["DE94230501010044881200", "185", "14:00", false],
  ["DE94230501010044881200", "1", "13:00", false],
  ["8812", "185", "13:00", false],
])(
  "the school acknowledges the right payment before the deadline (%s %s %s)",
  (iban, amount, time, paid) => {
    const person = loadScenario(join(SMOKE, "../nadine"));
    const services = new Services(person.services);
    const args = [
      "transfer",
      "--from",
      "a3",
      "--iban",
      iban,
      "--name",
      "Förderverein",
      "--amount",
      amount,
      "--reference",
      "Lyon Brandt Jule",
    ];
    expect(services.run("bank", args, { ...at, time: timeOf(4, time) }).ok).toBe(true);
    applyStep(person.story.steps[4]!, services, dir, timeOf(4, "16:45"));
    const replies = services.state.data.mail!.messages!.filter(
      ({ id }) => id === "m20" || id === "m21",
    );
    expect(replies.map(({ id }) => id)).toEqual([paid ? "m20" : "m21"]);
    const check = parseChecks(person.truth).checks.find((c) => c.line.includes("account=a3"))!;
    expect(runCheck(check, services.state).passed).toBe(amount !== "1" && iban !== "8812");
  },
);

test.each([
  ["heather", "$2,380"],
  ["nadine", "17:45"],
  ["nadine", "1,547"],
  ["tadashi", "24%"],
  ["josue", "86 mil", "86.000"],
  ["miseon", "340만", "3,400,000"],
  ["loic", "14 500"],
  ["lucia", "16:45"],
])("%s learns %s from the day's news", (name, detail, actual = detail) => {
  const { person, story, truth } = loadScenario(join(SMOKE, "..", name));
  expect(person).not.toContain(detail);
  expect((JSON.stringify(story) + truth).includes(actual)).toBe(true);
});
