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
  repository: string;
  skills: string[];
}

// A source written as another tool takes it. The message leads into the `nik add` command to type
// instead, which the entry point prints when it is sure of it.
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
