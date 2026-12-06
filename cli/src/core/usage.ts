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

export const usageError = (message: string, remedy?: string): UsageError =>
  new UsageError(message, remedy);
