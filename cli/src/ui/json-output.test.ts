import { expect, test } from "bun:test";
import { join } from "node:path";

const at = (file: string): string => JSON.stringify(join(import.meta.dir, file));

// startJson takes stdout over for the rest of the process, so each case runs in its own.
const run = async (body: string): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { endJson, setJsonReport, startJson } from ${at("json-output.ts")};
       import { fail, intro, isInteractive } from ${at("prompt.ts")};
       import { log } from ${at("log.ts")};
       const report = { verb: "Added", scope: "global", skills: [], lockfileChanged: false };
       ${body}`,
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
};

test("text for people goes to stderr, and the object is written once", async () => {
  const { stdout, stderr } = await run(
    `startJson(); setJsonReport(report); intro("nik add"); log.info("hello"); endJson(); endJson();`,
  );

  expect(JSON.parse(stdout)).toMatchObject({ scope: "global", skills: [] });
  expect(stderr).toContain("nik add");
  expect(stderr).toContain("hello");
});

test("an error writes a long object in full before the process exits", async () => {
  const { stdout, stderr, exitCode } = await run(
    `const name = "x".repeat(300_000);
     startJson(); setJsonReport({ ...report, skills: [{ kind: "up-to-date", name }] }); fail("broken");`,
  );

  expect(exitCode).toBe(1);
  expect(stderr).toBe("broken\n");
  expect(JSON.parse(stdout).skills[0].name).toHaveLength(300_000);
});

test("a run that stops before its report exists writes nothing to stdout", async () => {
  const { stdout, exitCode } = await run(`startJson(); fail("broken");`);

  expect(exitCode).toBe(1);
  expect(stdout).toBe("");
});

test("with JSON on stdout, no question is asked in a terminal", async () => {
  const { stderr } = await run(
    `process.stdin.isTTY = process.stdout.isTTY = true;
     const before = isInteractive(); startJson(); log.info(before + " " + isInteractive());`,
  );

  expect(stderr).toContain("true false");
});
