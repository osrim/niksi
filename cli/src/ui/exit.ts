// Ends a run that has printed its last line. `index.ts` catches it and calls `exitAfterOutput`, so
// code between here and there must not swallow it.
export class RunEnded extends Error {
  override name = "RunEnded";

  constructor(readonly exitCode: number) {
    super(`exit ${exitCode}`);
  }
}

const written = (stream: NodeJS.WriteStream): Promise<void> =>
  new Promise((resolve) => {
    // A reader that closed the pipe wants no more.
    stream.on("error", () => resolve());
    stream.end(() => resolve());
  });

// `process.exit` drops what a pipe has not taken yet, so end both streams and wait for them first.
// Nothing tells how much is still waiting: Bun reports 0. Letting the run end by itself would also
// wait for an open stdin or a pending release check. A terminal takes every write at once.
export const exitAfterOutput = async (exitCode: number): Promise<never> => {
  const pipes = [process.stdout, process.stderr].filter((stream) => !stream.isTTY);
  await Promise.all(pipes.map(written));
  process.exit(exitCode);
};
