const editDistance = (a: string, b: string): number => {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitute = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min(row[j - 1]! + 1, previous[j]! + 1, substitute));
    }
    previous = row;
  }
  return previous[b.length]!;
};

const MAX_DISTANCE = 2;

export const nearest = (input: string, candidates: string[]): string | undefined => {
  if (!input) return undefined;
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(input, candidate);
    if (distance > MAX_DISTANCE || distance >= candidate.length || distance >= bestDistance) {
      continue;
    }
    best = candidate;
    bestDistance = distance;
  }
  return best;
};

const OPPOSITES: Record<string, string> = { install: "uninstall", enable: "disable" };

// A typo of `uninstall` can be nearer to `install`. A close call names both, and a tie names the
// opposite, which asks before it removes anything.
export const suggestCommands = (input: string, names: string[]): string[] => {
  const best = nearest(input, names);
  if (best === undefined) return [];
  const opposite = OPPOSITES[best];
  if (opposite === undefined) return [best];
  const gap = editDistance(input, opposite) - editDistance(input, best);
  if (gap === 0) return [opposite];
  const hintsAtOpposite = [...input].some(
    (letter) => opposite.includes(letter) && !best.includes(letter),
  );
  return gap === 1 || hintsAtOpposite ? [best, opposite] : [best];
};
