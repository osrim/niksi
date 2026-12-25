import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as p from "@clack/prompts";
import type { Finding } from "../core/scan/index.ts";
import { MODE_FILE } from "../core/skill/files.ts";
import { captureOutput } from "../test-output.ts";
import { ask, reviewDecisions } from "./decisions.ts";
import * as pager from "./pager.ts";
import * as picker from "./search-picker.ts";

const skill = {
  name: "demo",
  files: [{ path: "SKILL.md", content: Buffer.from("demo\n"), mode: MODE_FILE }],
  findings: [],
};

const finding = (severity: Finding["severity"]): Finding => ({
  severity,
  confidence: "high",
  rule: "executable",
  help: "help",
  hint: "hint",
  detail: "detail",
});

afterEach(() => {
  mock.restore();
});

const labels = (call: unknown[]): string[] =>
  (call[0] as { options: { label: string }[] }).options.map(({ label }) => label);

describe("reviewDecisions", () => {
  test.each([
    ["Install", "demo has 1 critical finding. Install it?", "Install anyway"],
    ["Record", "demo has 1 critical finding. Record it?", "Record anyway"],
  ] as const)(
    "%s: a critical question offers to skip the skill, and Enter skips it",
    async (verb, message, anyway) => {
      const select = spyOn(p, "select").mockResolvedValue("skip");

      expect(await reviewDecisions(verb).approve(skill, "critical", [finding("critical")])).toBe(
        false,
      );

      const [call] = select.mock.calls;
      expect(call![0].message).toBe(message);
      expect(labels(call!)).toEqual(["Skip demo", anyway, "Read files…"]);
      expect(call![0].initialValue).toBe("skip");
    },
  );

  test("installing anyway approves the skill", async () => {
    spyOn(p, "select").mockResolvedValue("anyway");

    expect(await reviewDecisions("Install").approve(skill, "critical", [finding("critical")])).toBe(
      true,
    );
  });

  test.each([
    ["Install", "Install demo with 2 warn findings?"],
    ["Record", "Record demo with 2 warn findings?"],
  ] as const)(
    "%s: a warn question is a plain yes or no, and Enter says yes",
    async (verb, message) => {
      const select = spyOn(p, "select").mockResolvedValue("yes");

      expect(
        await reviewDecisions(verb).approve(skill, "warn", [finding("warn"), finding("warn")]),
      ).toBe(true);

      const [call] = select.mock.calls;
      expect(call![0].message).toBe(message);
      expect(labels(call!)).toEqual(["Yes", "No", "Read files…"]);
      expect(call![0].initialValue).toBe("yes");
    },
  );

  test("a critical question counts the warn findings it covers", async () => {
    const select = spyOn(p, "select").mockResolvedValue("skip");
    const decisions = reviewDecisions("Install");

    await decisions.approve(skill, "critical", [
      finding("critical"),
      finding("warn"),
      finding("warn"),
    ]);
    await decisions.approve(skill, "critical", [finding("critical"), finding("warn")]);
    await decisions.approve(skill, "critical", [finding("warn")]);

    expect(select.mock.calls.map(([call]) => call.message)).toEqual([
      "demo has 1 critical and 2 warn findings. Install it?",
      "demo has 1 critical and 1 warn findings. Install it?",
      "demo has 1 warn finding. Install it?",
    ]);
  });

  test("reading the files asks the same question again", async () => {
    const select = spyOn(p, "select").mockResolvedValueOnce("files").mockResolvedValueOnce("skip");
    const paged = spyOn(pager, "pageSkills").mockResolvedValue();

    expect(await reviewDecisions("Install").approve(skill, "critical", [finding("critical")])).toBe(
      false,
    );

    expect(paged).toHaveBeenCalledWith([skill], "files");
    expect(select.mock.calls.map(([call]) => call.message)).toEqual([
      "demo has 1 critical finding. Install it?",
      "demo has 1 critical finding. Install it?",
    ]);
  });

  test("Update: the changes and all the files open on their own, and both return to the question", async () => {
    const changed = { ...skill, diff: { stat: "", patch: "diff --git a/SKILL.md b/SKILL.md\n" } };
    const select = spyOn(p, "select")
      .mockResolvedValueOnce("changes")
      .mockResolvedValueOnce("files")
      .mockResolvedValueOnce("no");
    const paged = spyOn(pager, "pageSkills").mockResolvedValue();

    expect(await ask("Update 1 skill?", true, [skill, changed])).toBe(false);

    expect(paged.mock.calls).toEqual([
      [[skill, changed], "changes"],
      [[skill, changed], "files"],
    ]);
    expect(select.mock.calls.map(labels)).toEqual(
      Array.from({ length: 3 }, () => ["Yes", "No", "Read the changes…", "Read all files…"]),
    );
  });

  test("Update: a critical question counts new findings, offers to keep the installed version, and Enter keeps it", async () => {
    const select = spyOn(p, "select").mockResolvedValue("skip");

    expect(await reviewDecisions("Update").approve(skill, "critical", [finding("critical")])).toBe(
      false,
    );

    const [call] = select.mock.calls;
    expect(call![0].message).toBe("demo has 1 new critical finding. Update it?");
    expect(labels(call!)).toEqual(["Keep the installed version", "Update anyway", "Read files…"]);
    expect(call![0].initialValue).toBe("skip");
  });

  test("Update: a warn question counts new findings, is a plain yes or no, and Enter says yes", async () => {
    const select = spyOn(p, "select").mockResolvedValue("yes");

    expect(
      await reviewDecisions("Update").approve(skill, "warn", [finding("warn"), finding("warn")]),
    ).toBe(true);

    const [call] = select.mock.calls;
    expect(call![0].message).toBe("Update demo with 2 new warn findings?");
    expect(labels(call!)).toEqual(["Yes", "No", "Read files…"]);
    expect(call![0].initialValue).toBe("yes");
  });

  test("the Read files… hint says the scan only matches patterns", async () => {
    const select = spyOn(p, "select").mockResolvedValue("yes");

    await reviewDecisions("Install").approve(skill, "warn", [finding("warn")]);

    const [{ options }] = select.mock.calls[0]!;
    expect(options.find((option) => option.value === "files")).toEqual({
      value: "files",
      label: "Read files…",
      hint: "the scan only matches known patterns. Press q to return",
    });
  });

  test("dependency offers show their labels and return the picked selectors", async () => {
    const search = spyOn(picker, "searchPicker").mockResolvedValue(["helper"]);

    const picked = await reviewDecisions("Install").pickDependencies([
      { selector: "helper", label: "helper", hint: "helps" },
      { selector: "b/twin", label: "twin", detail: "b/twin", hint: "mentioned by demo" },
    ]);

    expect(picked).toEqual(["helper"]);
    const [{ options, required }] = search.mock.calls[0]!;
    expect(options).toEqual([
      { value: "helper", label: "helper", hint: "helps" },
      { value: "b/twin", label: "twin", detail: "b/twin", hint: "mentioned by demo" },
    ]);
    expect(required).toBe(false);
  });

  test("cancelling exits 130", async () => {
    const output = captureOutput();
    spyOn(picker, "searchPicker").mockResolvedValue(p.CANCEL_SYMBOL as never);
    const exit = spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exited");
    }) as typeof process.exit);

    await expect(
      reviewDecisions("Install").pickDependencies([
        { selector: "helper", label: "helper", hint: "" },
      ]),
    ).rejects.toThrow("exited");
    output.restore();

    expect(exit).toHaveBeenCalledWith(130);
  });
});
