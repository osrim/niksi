import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

let tmp: string;
const cli = join(import.meta.dir, "..", "index.ts");

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "niksi-list-cli-test-")));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

test("list --global --json reads the lockfile in the config directory, not the data directory", async () => {
  const home = join(tmp, "home");
  const data = join(tmp, "data", "niksi", "niksi-lock.json");
  await mkdir(dirname(data), { recursive: true });
  await writeFile(data, '{"lockfileVersion":1,"skills":{"tdd":{}}}\n');

  const child = Bun.spawn([process.execPath, cli, "list", "--global", "--json"], {
    cwd: tmp,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(tmp, "config"),
      XDG_DATA_HOME: join(tmp, "data"),
      NIKSI_HOME: undefined,
      CI: "1",
      NO_COLOR: "1",
      FORCE_COLOR: undefined,
      TERM: "dumb",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  expect(exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toMatchObject({
    lockfile: join(tmp, "config", "niksi", "niksi-lock.json"),
    skills: [],
  });
});
