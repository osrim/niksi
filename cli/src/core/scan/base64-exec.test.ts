import { expect, test } from "bun:test";
import { lineShapes, slowdown } from "../../test-timing.ts";
import { base64Exec } from "./base64-exec.ts";
import { judgedFinding } from "./judged-finding.ts";
import { readText } from "./skill-text.ts";

const inScript = (...lines: string[]) =>
  judgedFinding(base64Exec, readText("run.sh", lines.join("\n")));

test("a shell decoder piped into an interpreter that reads stdin", () => {
  expect(inScript("printf '\\x63\\x75\\x72\\x6c' | sh")?.severity).toBe("critical");
  expect(inScript("echo -e '\\x63\\x75\\x72\\x6c' | bash")?.severity).toBe("critical");
  expect(inScript("xxd -r -p payload.hex | sh")?.severity).toBe("critical");
  expect(inScript("openssl enc -d -base64 -in payload.b64 | python3")?.severity).toBe("critical");
  expect(inScript("cat payload.txt | rev | sh")?.severity).toBe("critical");
  expect(inScript("gunzip -c payload.gz | sudo bash -s")?.severity).toBe("critical");
});

test("a decoder that feeds data to a script or a file is not a match", () => {
  expect(inScript("xxd -r -p payload.hex | python3 parse.py")).toBeUndefined();
  expect(inScript("printf '\\x63' > out.bin")).toBeUndefined();
  expect(inScript("echo '\\x63' | sh")).toBeUndefined();
  expect(inScript("sh install.sh | rev")).toBeUndefined();
  expect(inScript("git rev-parse HEAD | sh")).toBeUndefined();
});

test("a decoder inside a substitution that eval, source, or sh -c runs", () => {
  expect(inScript('eval "$(xxd -r -p payload.hex)"')?.severity).toBe("critical");
  expect(inScript("source <(echo cGF5bG9hZA== | base64 -d)")?.severity).toBe("critical");
  expect(inScript('sh -c "$(rev < payload.txt)"')?.severity).toBe("critical");
  expect(inScript('cat "$(xxd -r -p name.hex)"')).toBeUndefined();
});

test("Python and JavaScript decoders passed to exec, eval, or new Function", () => {
  expect(inScript('exec("".join(map(chr, [105, 109])))')?.severity).toBe("critical");
  expect(inScript("exec(zlib.decompress(blob))")?.severity).toBe("critical");
  expect(inScript("eval(codecs.decode(blob, 'rot13'))")?.severity).toBe("critical");
  expect(inScript("exec(bytes.fromhex(blob))")?.severity).toBe("critical");
  expect(inScript("exec(marshal.loads(blob))")?.severity).toBe("critical");
  expect(inScript("eval(String.fromCharCode(99, 117))")?.severity).toBe("critical");
  expect(inScript('new Function(Buffer.from(blob, "base64").toString())()')?.severity).toBe(
    "critical",
  );
  expect(inScript("pattern = re.compile(source)")).toBeUndefined();
});

test("a call name built from pieces and os.system through __import__", () => {
  expect(inScript('getattr(builtins, "ex"+"ec")(code)')?.severity).toBe("critical");
  expect(inScript('__import__("os").system(cmd)')?.severity).toBe("critical");
  expect(inScript('getattr(obj, "name")(arg)')).toBeUndefined();
});

test("a getattr call counts only when its opening parenthesis is on the same line", () => {
  for (const space of [" \t", "\f", "\v", "\r", "\u00a0"]) {
    expect(inScript(`getattr(o, 'sy' + 'stem')${space}(cmd)`)?.line).toBe(1);
  }
  expect(inScript("getattr(o, 'sy' + 'stem')", "(cmd)")).toBeUndefined();
});

test("one line counts once, and a comment drops one level", () => {
  expect(
    inScript("echo cGF5bG9hZA== | base64 -d | sh", "data = base64.b64decode(blob)"),
  ).toMatchObject({
    severity: "critical",
    line: 1,
    detail: "echo cGF5bG9hZA== | base64 -d | sh",
  });
  expect(inScript("# echo cGF5bG9hZA== | base64 -d | sh")?.severity).toBe("warn");
});

const inMarkdown = (text: string) => judgedFinding(base64Exec, readText("SKILL.md", text));

test("openssl decodes through its enc and base64 subcommands, wherever -d falls", () => {
  expect(inScript("openssl base64 -in payload.b64 -d | sh")?.severity).toBe("critical");
  expect(inScript("openssl version -d | sh")).toBeUndefined();
  expect(inScript('"openssl enc" payload -d | sh')).toBeUndefined();
  expect(inMarkdown("Check openssl version, then openssl enc -d -base64 | sh")?.severity).toBe(
    "critical",
  );
  expect(inMarkdown("Check openssl version, then decode it with -d | sh")).toBeUndefined();
});

test("a word that names an Object member is not a decoder", () => {
  expect(inScript("constructor payload | sh")).toBeUndefined();
  expect(inScript("__proto__ payload | sh")).toBeUndefined();
  expect(inMarkdown("Then hasOwnProperty x hasOwnProperty echo | sh")).toBeUndefined();
});

test("a long run of spaces after an empty-string join scans in linear time", () => {
  const spaces = " ".repeat(20_000);
  // A token keeps its answer for the last line it read, so each run gets a line of its own.
  let run = 0;
  const { ratio, rounds } = slowdown(
    () => inScript(`''.join(${spaces}${run++}`),
    () => inScript(`''.join(${run++}${spaces}`),
  );
  expect(ratio, rounds).toBeLessThan(3);
});

test("a long prose line scans in linear time", () => {
  for (const words of ["ordinary ", "base64 ", "openssl enc "]) {
    const text = words.repeat(60_000);
    const start = performance.now();
    expect(inMarkdown(text)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  }
});

test("a match quotes from the first decoder or sink to the first partner after it", () => {
  expect(inScript("Buffer.from(atob(eval(x)), 'base64')")?.detail).toBe("atob(eval(");
  expect(inScript("x = 1; exec(b64decode(a)) and b64decode(b)")?.detail).toBe("exec(b64decode");
  expect(inScript("getattr(a)(b); getattr(o, 'sy' + 'stem') (cmd)")?.detail).toBe(
    "getattr(o, 'sy' + 'stem') (",
  );
});

test.each([
  "b64decode",
  "eval(",
  "Buffer.from(",
  "getattr('",
  "getattr(o, 'a' + 'b')\f",
  "eval(atob(",
])("a long line of %p scans in linear time", (word) => {
  const { ratio, rounds } = slowdown(
    () => inScript(lineShapes(word).oneLine),
    () => inScript(lineShapes(word).ownLines),
  );
  expect(ratio, rounds).toBeLessThan(3);
});

test("exec runs what a substitution decodes, behind other builtins too", () => {
  expect(inScript("exec foo <(base64 -d a.b64)")?.severity).toBe("critical");
  expect(inScript("command exec foo <(base64 -d a.b64)")?.severity).toBe("critical");
});
