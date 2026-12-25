import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as p from "@clack/prompts";
import type { RunReport, SkillOutcome } from "../core/run-report.ts";
import { spawnTerminal } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput, setInteractive, type CapturedOutput } from "../test-output.ts";
import {
  askConfirm,
  askMultiselect,
  askSelect,
  fail,
  intro,
  isInteractive,
  noteInFrame,
  outro,
  requireTTY,
  unwrap,
  withSpinner,
} from "./prompt.ts";
import * as picker from "./search-picker.ts";

let output: CapturedOutput;
let restoreTty: () => void;
let exits: number[];

const controlSpinnerTicks = (): (() => void) => {
  let tick: () => void;
  spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void) => {
    tick = callback;
    return setTimeout(() => {}, 30_000).unref();
  }) as typeof setInterval);
  return () => tick();
};

const runSpinnerWithInput = (input: string, signal?: "SIGINT" | "SIGTERM") => {
  let sent = false;
  return spawnTerminal(
    [
      process.execPath,
      "-e",
      `import { withSpinner } from "./prompt.ts";
      await withSpinner("Loading fixture", () => new Promise((resolve) => {
        process.stdin.once("data", () => {
          const signal = ${JSON.stringify(signal ?? null)};
          if (signal) {
            process.once(signal, () => setImmediate(resolve));
            process.kill(process.pid, signal);
          } else {
            setImmediate(resolve);
          }
        });
      }), () => "Finished fixture");`,
    ],
    { cwd: import.meta.dir, env: { ...process.env, TERM: "xterm-256color", NO_COLOR: "1" } },
    (text, terminal) => {
      if (sent || !text.includes("Loading fixture")) return;
      sent = true;
      terminal.write(input);
    },
  );
};

beforeEach(() => {
  output = captureOutput();
  restoreTty = setInteractive(false);
  exits = [];
  spyOn(process, "exit").mockImplementation(((code?: number) => {
    exits.push(code ?? 0);
    throw new Error("exit");
  }) as typeof process.exit);
});

afterEach(() => {
  mock.restore();
  restoreTty();
});

describe("isInteractive", () => {
  test("needs a terminal on both stdin and stdout", () => {
    expect(isInteractive()).toBe(false);
    process.stdin.isTTY = true;
    expect(isInteractive()).toBe(false);
    process.stdout.isTTY = true;
    expect(isInteractive()).toBe(true);
  });
});

describe("unwrap", () => {
  test("passes an answer through", () => {
    expect(unwrap("project")).toBe("project");
    expect(exits).toEqual([]);
  });

  test("a cancelled prompt exits 130", () => {
    expect(() => unwrap(p.CANCEL_SYMBOL)).toThrow("exit");
    expect(exits).toEqual([130]);
    expect(output.text()).toContain("Cancelled.");
  });
});

describe("fail", () => {
  test("before the frame opens, it prints one plain block on stderr and exits 1", () => {
    expect(() => fail("broken\nFix it.")).toThrow("exit");
    expect(exits).toEqual([1]);
    expect(output.stderr()).toBe("broken\nFix it.\n");
    expect(output.stdout()).toBe("");
  });

  test("after the frame opens, it logs on stderr and closes the frame on stdout", () => {
    intro("nik demo");
    expect(() => fail("broken")).toThrow("exit");
    expect(exits).toEqual([1]);
    expect(output.stderr()).toContain("broken");
    expect(output.stderr()).not.toContain("└");
    expect(output.stdout()).toStartWith("┌  nik demo");
    expect(output.stdout().trimEnd()).toEndWith("└  Stopped.");
  });

  test("a note held for the frame prints as information once the frame opens", () => {
    noteInFrame("Home directory. Using global scope.");
    intro("nik demo");
    outro("done");
    expect(output.stderr()).toContain("●  Home directory. Using global scope.");
    expect(output.text()).not.toContain("▲");
  });

  test("a note held for the frame prints above an error that comes first", () => {
    noteInFrame("Home directory. Using global scope.");
    expect(() => fail("broken")).toThrow("exit");
    expect(output.stderr()).toBe("Home directory. Using global scope.\nbroken\n");
  });
});

describe("outro", () => {
  const summary = "alpha-skill-with-a-long-name, bravo-skill-with-a-long-name are up to date.";

  test("in a terminal, a long closing line wraps under its text", () => {
    setInteractive(true);
    const columns = process.stdout.columns;
    process.stdout.columns = 40;
    try {
      outro(summary);
    } finally {
      process.stdout.columns = columns;
    }
    const lines = output.text().trimEnd().split("\n");
    const last = lines.findIndex((line) => line.startsWith("└  "));
    expect(lines.length - last).toBeGreaterThan(1);
    for (const line of lines.slice(last)) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    for (const line of lines.slice(last + 1)) expect(line).toStartWith("     ");
    expect(lines.slice(last).join(" ").replaceAll(/\s+/gu, " ")).toContain("are up to date.");
  });

  test("piped, a long closing line stays whole", () => {
    outro(summary);
    expect(output.text().trimEnd().split("\n").at(-1)).toBe(`└  ${summary}`);
  });
});

describe("requireTTY", () => {
  test("without a terminal it names the question and the remedy and exits 2", () => {
    expect(() => requireTTY("nik add needs confirmation", "Pass -y to proceed.")).toThrow("exit");
    expect(exits).toEqual([2]);
    expect(output.text()).toContain(
      "nik add needs confirmation, and there is no terminal to ask.\nPass -y to proceed.",
    );
  });

  test("in a terminal it lets the prompt run", () => {
    setInteractive(true);
    requireTTY("nik add needs confirmation", "Pass -y to proceed.");
    expect(exits).toEqual([]);
  });

  test.each<[SkillOutcome, number]>([
    [{ kind: "blocked", name: "a", findings: [], retry: "nik add a -p" }, 3],
    [{ kind: "failed", name: "a", error: "nope" }, 2],
  ])("without a terminal, a run that recorded %o exits %i", (skill, code) => {
    const report: RunReport = {
      verb: "Added",
      scope: "project",
      skills: [skill],
      lockfileChanged: false,
    };
    expect(() => requireTTY("nik add needs confirmation", "Pass -y to proceed.", report)).toThrow(
      "exit",
    );
    expect(exits).toEqual([code]);
  });
});

describe("withSpinner", () => {
  let restoreEnv: () => void;

  beforeEach(() => {
    restoreEnv = captureEnv("CI", "ACCESSIBLE");
    delete process.env.CI;
    delete process.env.ACCESSIBLE;
  });

  afterEach(() => restoreEnv());

  test("animation keeps the loading text visible between frames", async () => {
    setInteractive(true);
    const tick = controlSpinnerTicks();

    await withSpinner(
      "Fetching skills",
      () => {
        tick();
        expect(output.text()).toContain("Fetching skills");
        const firstFrame = output.raw();
        tick();
        const update = output.raw().slice(firstFrame.length);
        expect(update).not.toContain("\u001B[J");
        expect(update).not.toContain("Fetching skills");
        expect(update).toContain(p.unicode ? "◐" : "o");
        return Promise.resolve();
      },
      () => "Fetched skills",
    );
  });

  test("animation and cleanup move back to the first row of a wrapped label", async () => {
    setInteractive(true);
    const tick = controlSpinnerTicks();
    const columns = process.stdout.columns;
    process.stdout.columns = 18;
    try {
      await withSpinner(
        "Fetching demo skills",
        () => {
          tick();
          expect(output.text()).toContain("Fetching demo\n│    skills");
          const firstFrame = output.raw();
          tick();
          const update = output.raw().slice(firstFrame.length);
          expect(update).toContain("\u001B[1A\r");
          expect(update).not.toContain("skills");
          return Promise.resolve();
        },
        () => null,
      );
      expect(output.raw()).toContain("\u001B[1A\r\u001B[J");
    } finally {
      process.stdout.columns = columns;
    }
  });

  test("a new label replaces every row of the old one", async () => {
    setInteractive(true);
    const tick = controlSpinnerTicks();
    const columns = process.stdout.columns;
    process.stdout.columns = 18;
    try {
      await withSpinner(
        "Fetching demo skills",
        (show) => {
          tick();
          const firstFrame = output.raw();
          show("Fetching (3 of 9)");
          expect(output.raw()).toBe(firstFrame);
          tick();
          const update = output.raw().slice(firstFrame.length);
          expect(update).toStartWith("\u001B[1A\r\u001B[J");
          expect(Bun.stripANSI(update)).toContain("Fetching (3\n│    of 9)");
          return Promise.resolve();
        },
        () => "Fetched skills",
      );
    } finally {
      process.stdout.columns = columns;
    }
    expect(output.text()).toEndWith("◇  Fetched skills\n");
  });

  test.each([
    ["piped output", false, undefined],
    ["a CI terminal", true, "CI"],
    ["a screen reader", true, "ACCESSIBLE"],
  ])("a new label prints nothing for %s", async (_name, interactive, mode) => {
    setInteractive(interactive);
    if (mode) process.env[mode] = "true";
    const tick = controlSpinnerTicks();
    await withSpinner(
      "Fetching",
      (show) => {
        if (interactive) tick();
        show("Fetching (3 of 9)");
        if (interactive) tick();
        return Promise.resolve();
      },
      () => "Fetched skills",
    );
    expect(output.text()).not.toContain("3 of 9");
    expect(output.text()).toContain("Fetched skills\n");
  });

  test("typing while the spinner runs leaves its label alone", async () => {
    const result = await runSpinnerWithInput("\u007F\u001B[D\r");
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("Finished fixture");
    expect(result.output).not.toContain("\u001B[0K");
  });

  test.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("%s restores the cursor and interrupts the work", async (signal, code) => {
    const result = await runSpinnerWithInput("x", signal);
    expect(result.exitCode).toBe(code);
    expect(result.output).toContain("\u001B[?25h");
    expect(result.output).not.toContain("Finished fixture");
  });

  test("Ctrl+C restores the cursor and interrupts the work", async () => {
    const result = await runSpinnerWithInput("\u0003");
    expect(result.exitCode).toBe(130);
    expect(result.output).toContain("\u001B[?25h");
    expect(result.output).toContain(p.settings.messages.cancel);
    expect(result.output).not.toContain("Finished fixture");
  });

  test.each([
    ["CI", "Reading..."],
    ["ACCESSIBLE", "Reading\n"],
  ])("%s keeps Clack's loading output", async (mode, loading) => {
    setInteractive(true);
    process.env[mode] = "true";
    const tick = controlSpinnerTicks();
    await withSpinner(
      "Reading",
      () => {
        tick();
        expect(output.text()).toContain(loading);
        return Promise.resolve();
      },
      () => "Read skills",
    );
    expect(output.text()).toContain("Read skills\n");
  });

  test("returns the work's result and prints the done line", async () => {
    setInteractive(true);
    expect(
      await withSpinner(
        "Reading",
        () => Promise.resolve(3),
        (n) => `Read ${n}`,
      ),
    ).toBe(3);
    expect(output.text()).toContain("Read 3");
  });

  test("a null done line clears the spinner instead of stopping it", async () => {
    setInteractive(true);
    const tick = controlSpinnerTicks();

    await withSpinner(
      "Checking",
      () => {
        tick();
        return Promise.resolve(0);
      },
      () => null,
    );

    expect(output.raw()).toContain("\r\u001B[J");
    expect(output.raw()).toEndWith("\u001B[?25h");
    expect(output.text()).not.toContain("◇");
  });

  test("a failure marks the spinner failed and rethrows", async () => {
    setInteractive(true);
    await expect(
      withSpinner(
        "Fetching",
        () => Promise.reject(new Error("offline")),
        () => "done",
      ),
    ).rejects.toThrow("offline");
    expect(output.text()).toContain("■  Fetching: failed");
    expect(output.text()).not.toContain("▲");
  });

  test("a done line longer than the terminal wraps inside the gutter", async () => {
    setInteractive(true);
    const columns = process.stdout.columns;
    process.stdout.columns = 40;
    try {
      await withSpinner(
        "Fetching",
        () => Promise.resolve(0),
        () => "/Users/someone/projects/a-very-long-directory-name/skills: 12 skills",
      );
    } finally {
      process.stdout.columns = columns;
    }
    const lines = output.text().trimEnd().split("\n");
    const done = lines.findIndex((line) => line.startsWith("◇  /Users"));
    expect(done).toBeGreaterThan(-1);
    expect(lines.length - done).toBeGreaterThan(1);
    for (const line of lines.slice(done)) {
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    }
    for (const line of lines.slice(done + 1)) expect(line).toStartWith("│  ");
    expect(lines.slice(done).join("")).toContain("12 skills");
  });

  describe("without a terminal", () => {
    const CURSOR_CODE = "\u001B[?";

    test("prints one plain line per step", async () => {
      await withSpinner(
        "Reading",
        () => Promise.resolve(3),
        (n) => `Read ${n}`,
      );
      expect(output.raw()).not.toContain(CURSOR_CODE);
      expect(output.text()).toBe("│\n◇  Read 3\n");
    });

    test("a null done line prints nothing", async () => {
      await withSpinner(
        "Checking",
        () => Promise.resolve(0),
        () => null,
      );
      expect(output.raw()).toBe("");
    });

    test("a failure prints the failed line", async () => {
      await expect(
        withSpinner(
          "Fetching",
          () => Promise.reject(new Error("offline")),
          () => "done",
        ),
      ).rejects.toThrow("offline");
      expect(output.raw()).not.toContain(CURSOR_CODE);
      expect(output.text()).toBe("│\n■  Fetching: failed\n");
    });
  });
});

test("a cancelled askMultiselect exits 130", async () => {
  spyOn(picker, "searchPicker").mockResolvedValue(p.CANCEL_SYMBOL);
  const question = { message: "Which?", options: [], noun: "skill", required: true };
  await expect(askMultiselect(question)).rejects.toThrow("exit");
  expect(exits).toEqual([130]);
});

describe("each output function escapes a raw string", () => {
  const HOSTILE = "a\u001B[2J\u001B[8mb\u009Bc\rd\u202Ee";
  const SHOWN = "a^[[2J^[[8mb<U+009B>c^Md<U+202E>e";

  const expectShown = (): void => {
    expect(output.raw()).toContain(SHOWN);
    expect(output.raw()).not.toContain(HOSTILE);
    for (const code of ["\u001B[2J", "\u001B[8m", "\u009B", "\rd", "\u202E"]) {
      expect(output.raw()).not.toContain(code);
    }
  };

  test.each<[string, () => unknown]>([
    ["intro", () => intro(HOSTILE)],
    ["outro", () => outro(HOSTILE)],
    [
      "noteInFrame",
      () => {
        noteInFrame(HOSTILE);
        intro("nik demo");
      },
    ],
    ["fail before the frame opens", () => expect(() => fail(HOSTILE)).toThrow("exit")],
    [
      "fail after the frame opens",
      () => {
        intro("nik demo");
        expect(() => fail(HOSTILE)).toThrow("exit");
      },
    ],
    ["requireTTY", () => expect(() => requireTTY(HOSTILE, HOSTILE)).toThrow("exit")],
  ])("%s", (_name, print) => {
    outro("closed");
    print();
    outro("closed");
    expectShown();
  });

  test.each([
    ["piped", false, undefined],
    ["in a terminal", true, undefined],
    ["in CI", true, "true"],
  ])("a spinner %s", async (_name, interactive, ci) => {
    const restoreEnv = captureEnv("CI", "ACCESSIBLE");
    delete process.env.CI;
    delete process.env.ACCESSIBLE;
    if (ci !== undefined) process.env.CI = ci;
    setInteractive(interactive);
    const tick = controlSpinnerTicks();
    try {
      await withSpinner(
        HOSTILE,
        () => {
          if (interactive) tick();
          return Promise.resolve();
        },
        () => HOSTILE,
      );
      await expect(
        withSpinner(
          HOSTILE,
          () => Promise.reject(new Error("offline")),
          () => "",
        ),
      ).rejects.toThrow("offline");
    } finally {
      restoreEnv();
    }
    expect(output.raw()).toContain(`${SHOWN}: failed`);
    for (const code of ["\u001B[2J", "\u001B[8m", "\u009B", "\rd", "\u202E"]) {
      expect(output.raw()).not.toContain(code);
    }
  });

  test("the prompts show the escaped text and return the raw value", async () => {
    const options = [{ value: HOSTILE, label: HOSTILE, hint: HOSTILE }];
    const shown = { message: SHOWN, options: [{ value: HOSTILE, label: SHOWN, hint: SHOWN }] };
    const confirm = spyOn(p, "confirm").mockResolvedValue(true);
    const select = spyOn(p, "select").mockResolvedValue(HOSTILE);

    expect(await askConfirm({ message: HOSTILE, initialValue: true })).toBe(true);
    expect(await askSelect({ message: HOSTILE, options, initialValue: HOSTILE })).toBe(HOSTILE);

    expect(confirm.mock.calls[0]![0]).toMatchObject({ message: SHOWN });
    expect(select.mock.calls[0]![0]).toMatchObject(shown);
  });

  test("a label and a hint stay on one row", async () => {
    const select = spyOn(p, "select").mockResolvedValue("a\nb");
    const options = [{ value: "a\nb", label: "a\nb", hint: "c\td" }];

    await askSelect({ message: "Which?", options, initialValue: "a\nb" });

    expect(select.mock.calls[0]![0].options).toEqual([
      { value: "a\nb", label: "a^Jb", hint: "c^Id" },
    ]);
  });
});
