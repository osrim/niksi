import { expect, test } from "bun:test";
import { join } from "node:path";

const EXIT = join(import.meta.dir, "exit.ts");
const SIZE = 1_000_000;

const PROBE = `
  const { exitAfterOutput } = await import(${JSON.stringify(EXIT)});
  process.stdout.write("o".repeat(${SIZE}));
  process.stderr.write("e".repeat(${SIZE}));
  process.stdin.resume();
  await exitAfterOutput(3);
`;

// The shell runs the probe as "$@", with a pipe that nobody closes as its stdin.
const probe = (pipeline: string): Promise<string> => {
  const child = Bun.spawn(["sh", "-c", pipeline, "sh", process.execPath, "-e", PROBE], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  return new Response(child.stdout).text();
};

test.each([
  ["stdout", '"$@" 2>/dev/null | { sleep 1; wc -c; }'],
  ["stderr", '"$@" 2>&1 >/dev/null | { sleep 1; wc -c; }'],
])(
  "exitAfterOutput delivers all of %s to a late reader, although stdin is open",
  async (_name, pipeline) => {
    expect((await probe(pipeline)).trim()).toBe(String(SIZE));
  },
);

test("exitAfterOutput exits with its code when the readers are gone", async () => {
  const gone = '{ { "$@"; echo "exit $?" >&3; } 2>&1 | true; } 3>&1';
  expect(await probe(gone)).toBe("exit 3\n");
});
