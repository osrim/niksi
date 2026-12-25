const elapsed = (run: () => unknown): number => {
  const started = performance.now();
  run();
  return performance.now() - started;
};

const milliseconds = (times: number[]): string => times.map((time) => time.toFixed(1)).join(", ");

// How many times longer `hostile` takes than `baseline`, an input of the same size that takes the
// linear path. The two alternate, the one that runs first swaps each round, and the fastest run of
// each counts, so a slow or busy machine slows both alike and a fixed number of milliseconds never
// decides the result. `rounds` lists every run's time, for the assertion's failure message.
export const slowdown = (
  hostile: () => unknown,
  baseline: () => unknown,
  count = 3,
): { ratio: number; rounds: string } => {
  const hostileTimes: number[] = [];
  const baselineTimes: number[] = [];
  for (let round = 0; round < count; round++) {
    if (round % 2 === 0) {
      baselineTimes.push(elapsed(baseline));
      hostileTimes.push(elapsed(hostile));
    } else {
      hostileTimes.push(elapsed(hostile));
      baselineTimes.push(elapsed(baseline));
    }
  }
  return {
    ratio: Math.min(...hostileTimes) / Math.min(...baselineTimes),
    rounds: `hostile ms by round: ${milliseconds(hostileTimes)}; baseline ms by round: ${milliseconds(baselineTimes)}; baseline runs first in odd rounds`,
  };
};

// `run` at `size` against `parts` runs that share the size. A linear scan takes as long either way,
// and a quadratic one `parts` times as long at full size. More parts leave more room for noise.
export const partsSlowdown = (
  run: (size: number) => unknown,
  size: number,
  parts: number,
): { ratio: number; rounds: string } =>
  slowdown(
    () => run(size),
    () => {
      for (let part = 0; part < parts; part++) run(size / parts);
    },
  );

export const quarterSlowdown = (
  run: (size: number) => unknown,
  size: number,
): { ratio: number; rounds: string } => partsSlowdown(run, size, 4);

// Whether `run` takes longer at `size` than twice eight runs at an eighth of it. One round settles
// a linear scan, so a check of many inputs stays short. A round over the limit is measured again.
export const growsFaster = (run: (size: number) => unknown, size: number): string | undefined => {
  const measure = (count?: number) =>
    slowdown(
      () => run(size),
      () => {
        for (let part = 0; part < 8; part++) run(size / 8);
      },
      count,
    );
  if (measure(1).ratio < 2) return undefined;
  const { ratio, rounds } = measure();
  return ratio < 2 ? undefined : `${ratio.toFixed(1)} times the baseline; ${rounds}`;
};

let calls = 0;

// One long line of `word`, and the same text with `word` on lines of its own. A scan that rereads
// a line from every match is slow on the long line only. A scan token keeps its answer for the
// last line it read, so a number at the end makes each call's text new.
export const lineShapes = (word: string, count = 5_000): { oneLine: string; ownLines: string } => {
  const call = String(calls++).padStart(8, "0");
  return {
    oneLine: `${word} `.repeat(count) + call,
    ownLines: `${word}\n`.repeat(count) + call,
  };
};
