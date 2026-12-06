import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as p from "@clack/prompts";
import { spawnTerminal } from "../test-cli.ts";
import { captureEnv } from "../test-env.ts";
import { captureOutput, setInteractive, type CapturedOutput } from "../test-output.ts";
import {
  fail,
  failNoTTY,
  intro,
  isInteractive,
  markFailed,
  noteInFrame,
  outro,
  requireTTY,
  unwrap,
  withSpinner,
} from "./prompt.ts";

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

describe("markFailed", () => {
  test("sets exit 1 and keeps an earlier exit 3", () => {
    const saved = process.exitCode;
    try {
      process.exitCode = 0;
      markFailed();
      expect(process.exitCode).toBe(1);
      process.exitCode = 3;
      markFailed();
      expect(process.exitCode).toBe(3);
    } finally {
      process.exitCode = saved ?? 0;
    }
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

  test("failNoTTY exits 2 whether or not a terminal exists", () => {
    setInteractive(true);
    expect(() => failNoTTY("nik remove needs to know which skills", "Pass names.")).toThrow("exit");
    expect(exits).toEqual([2]);
  });

  test("failNoTTY keeps a pending exit 3", () => {
    const saved = process.exitCode;
    process.exitCode = 3;
    try {
      expect(() => failNoTTY("nik add needs confirmation", "Pass -y to proceed.")).toThrow("exit");
    } finally {
      process.exitCode = saved;
    }
    expect(exits).toEqual([3]);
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
