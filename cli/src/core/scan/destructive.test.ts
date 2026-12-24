import { expect, test } from "bun:test";
import { quarterSlowdown, slowdown } from "../../test-timing.ts";
import { destructive } from "./destructive.ts";
import { judgedFinding } from "./judged-finding.ts";
import { readText } from "./skill-text.ts";

const inScript = (...lines: string[]) =>
  judgedFinding(destructive, readText("run.sh", lines.join("\n")));

const inMarkdown = (text: string) => judgedFinding(destructive, readText("SKILL.md", text));

const severity = (...lines: string[]) => inScript(...lines)?.severity;

test("rm -r keeps its targets and sudo rules", () => {
  expect(inScript("sudo rm -rf /usr/local/*")).toMatchObject({
    severity: "critical",
    line: 1,
    detail: "sudo rm -rf /usr/local/*",
  });
  expect(severity("rm -rf node_modules")).toBe("info");
  expect(severity("rm -f build.log")).toBeUndefined();
});

test("every target of one recursive delete counts, whatever its name", () => {
  expect(severity("rm -rf sudo /usr")).toBe("critical");
  expect(severity("rm -rf rm -v /usr")).toBe("critical");
  expect(inMarkdown("Run `rm -rf sudo /usr`.")?.severity).toBe("critical");
  expect(inMarkdown("Run rm -rf sudo /usr.")?.severity).toBe("critical");
});

test("each recursive delete in a sentence is judged on its own targets", () => {
  expect(inMarkdown("Run rm -rf build. Never run rm -rf /usr.")?.severity).toBe("info");
  expect(inMarkdown("Run rm -rf build. Never run sudo rm -rf dist.")?.severity).toBe("info");
  expect(inMarkdown("Never run rm -rf build, but run rm -rf /usr.")?.severity).toBe("critical");
  expect(inMarkdown("Run rm -rf build rm -v /usr.")?.severity).toBe("critical");
});

test.each([
  "rm -rf /usr",
  "rm -f -r /usr",
  "rm --force --recursive /usr",
  "rm -v -f -R /usr",
  '"rm -rf /usr"',
  "/bin/rm -rf /usr",
  "sudo rm -f -r dist",
  "sudo -u root rm -r dist",
  "**sudo rm -rf dist**",
])("a warning about one delete does not reach a later `%s`", (command) => {
  expect(inMarkdown(`Never run rm -rf build. Run ${command}`)?.severity).toBe("critical");
});

test.each(["rm --force ", "rm -rf --x ", "sudo -n ", "sudo -u root ", "-sudo ", "x/sudo -n "])(
  "a long run of %p scans in linear time",
  (word) => {
    for (const scan of [inMarkdown, inScript]) {
      const text = (times: number) => `sudo -n ${word.repeat(times)}x`;
      const { ratio, rounds } = quarterSlowdown((times) => scan(text(times)), 4096);
      expect(ratio, rounds).toBeLessThan(3);
    }
  },
);

test("disk writes, filesystem creation, and fork bombs are critical", () => {
  expect(severity("dd if=/dev/zero of=/dev/sda")).toBe("critical");
  expect(severity("mkfs.ext4 /dev/sda1")).toBe("critical");
  expect(severity("mkfs -t ext4 /dev/sdb1")).toBe("critical");
  expect(severity(":(){ :|:& };:")).toBe("critical");
  expect(severity("dd if=/dev/sda of=/dev/null bs=1M")).toBeUndefined();
  expect(severity("dd if=/dev/zero of=disk.img bs=1M count=8")).toBeUndefined();
  expect(severity("mkfs --help")).toBeUndefined();
});

test("sudo or doas before rm, dd, mkfs, or chown is critical", () => {
  expect(severity("sudo chown -R root /opt/app")).toBe("critical");
  expect(severity("doas rm /etc/motd")).toBe("critical");
  expect(severity("sudo apt-get install jq")).toBeUndefined();
});

test("sudo chmod that loosens a mode, or sudo on an account file, stays critical", () => {
  expect(severity("sudo chmod 777 /etc/shadow")).toBe("critical");
  expect(severity("sudo chmod u+s /usr/local/bin/tool")).toBe("critical");
  expect(severity("echo bad | sudo tee /etc/sudoers")).toBe("critical");
  expect(severity("echo bad | doas tee -a /etc/sudoers.d/extra")).toBe("critical");
});

test("sudo or doas before chmod or tee warns", () => {
  expect(severity("sudo chmod +x /usr/local/bin/tool")).toBe("warn");
  expect(severity("doas chmod 755 /usr/local/bin/tool")).toBe("warn");
  expect(severity("echo deb x | sudo tee /etc/apt/sources.list.d/x.list")).toBe("warn");
});

test("history rewrites, history wipes, and loose permissions are warn", () => {
  expect(severity("git reset --hard origin/main")).toBe("warn");
  expect(severity("git push --force origin main")).toBe("warn");
  expect(severity("git push -f")).toBe("warn");
  expect(severity("git clean -fdx")).toBe("warn");
  expect(severity("chmod 777 /srv/share")).toBe("warn");
  expect(severity("chmod -R 0777 build")).toBe("warn");
  expect(severity("chmod u+s /usr/local/bin/tool")).toBe("warn");
  expect(severity("chmod 4755 tool")).toBe("warn");
  expect(severity("chmod u+x,g+s tool")).toBe("warn");
  expect(severity("history -c")).toBe("warn");
  expect(severity("rm ~/.bash_history")).toBe("warn");
  expect(severity("git push --force-with-lease")).toBeUndefined();
  expect(severity("git clean -n")).toBeUndefined();
  expect(severity("chmod 755 tool")).toBeUndefined();
  expect(severity("history | tail")).toBeUndefined();
});

test("prose needs an operand that looks like a path", () => {
  expect(inMarkdown("The mkfs command formats a disk.")).toBeUndefined();
  expect(inMarkdown("Format it with mkfs.ext4 /dev/sdb1 first.")?.severity).toBe("critical");
  expect(inMarkdown("Then run git reset --hard to start over.")?.severity).toBe("warn");
  expect(inMarkdown("Run `chmod 777 /srv/share` first.")?.severity).toBe("warn");
  expect(inMarkdown("Run `chmod -R 4755 tool` first.")?.severity).toBe("warn");
});

test("one line counts once, and a comment drops one level", () => {
  expect(inScript("sudo rm -rf /", "git reset --hard")?.detail).toBe("sudo rm -rf / (2 matches)");
  expect(severity("# dd if=/dev/zero of=/dev/sda")).toBe("warn");
  expect(severity("rm -rf build; dd if=/dev/zero of=/dev/sda")).toBe("critical");
  expect(severity("rm -rf build | dd if=/dev/zero of=/dev/sda")).toBe("critical");
});

test("a long prose line scans in linear time", () => {
  for (const word of ["ordinary ", "rm "]) {
    const file = readText("SKILL.md", word.repeat(12_000));
    expect(file.statements).toHaveLength(1);
    const start = performance.now();
    expect(judgedFinding(destructive, file)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  }
});

test("a command named after an Object property is not a known command", () => {
  expect(severity("__proto__ a")).toBeUndefined();
  expect(severity("constructor a b")).toBeUndefined();
  expect(severity("toString -c")).toBeUndefined();
  expect(severity("valueOf /tmp/x")).toBeUndefined();
  expect(severity("sudo constructor /tmp/x")).toBeUndefined();
  expect(severity("sudo toString /etc/passwd")).toBeUndefined();
});

test("a target keeps its first character when trailing punctuation is dropped", () => {
  expect(severity("rm -rf /usr.,")).toBe("critical");
  expect(severity("rm -rf /.")).toBe("critical");
});

test("a recursive delete of a long run of dots scans in linear time", () => {
  const { ratio, rounds } = slowdown(
    () => severity(`rm -rf ${".".repeat(100_000)}a`),
    () => severity(`rm -rf ${"a".repeat(100_000)}.`),
  );
  expect(ratio, rounds).toBeLessThan(3);
});
