import { toJson } from "../core/json.ts";
import { runJson } from "../core/run-json.ts";
import type { RunReport } from "../core/run-report.ts";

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

export const endJson = (): void => {
  if (!started || report === undefined) return;
  const text = toJson(runJson(report));
  report = undefined;
  // process.exit cuts a long process.stdout.write to a pipe short. console.log writes it all.
  console.log(text);
};
