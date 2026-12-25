import { toJson } from "../core/json.ts";
import { runJson } from "../core/run-json.ts";
import type { RunReport } from "../core/run-report.ts";
import { block, type Printable } from "./style.ts";

let started = false;
let report: RunReport | undefined;

export const writesJson = (): boolean => started;

// From here on stdout belongs to the JSON. What a person reads goes to stderr.
export const startJson = (): void => {
  started = true;
  process.stdout.write = process.stderr.write.bind(process.stderr);
};

// A run that ends before its report exists, as on a usage error, writes nothing to stdout.
export const setJsonReport = (run: RunReport): void => {
  report = run;
};

const escapeError = <T extends { error?: string }>(entry: T): T =>
  entry.error === undefined ? entry : { ...entry, error: String(block(entry.error)) };

// `error` is the message of a run that stops before its end.
export const endJson = (error?: Printable): void => {
  if (!started || report === undefined) return;
  const run = escapeError(runJson(report, error === undefined ? undefined : String(error)));
  const text = toJson({ ...run, skills: run.skills.map(escapeError) });
  report = undefined;
  // process.exit cuts a long process.stdout.write to a pipe short. console.log writes it all.
  console.log(text);
};
