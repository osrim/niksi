export const USAGE_ERROR = "UsageError";

export class UsageError extends Error {
  override name = USAGE_ERROR;

  constructor(
    message: string,
    readonly remedy?: string,
  ) {
    super(message);
  }
}

interface Retyped {
  coordinate: string;
  names: string[];
}

// A source written as another tool takes it. The message leads into the `nik add` command to type
// instead, which the entry point prints with the other words of the run.
export class RetypeError extends Error {
  constructor(
    message: string,
    readonly retyped: Retyped,
  ) {
    super(message);
  }
}

export const usageError = (message: string, remedy?: string): UsageError =>
  new UsageError(message, remedy);
