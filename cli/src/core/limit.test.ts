import { expect, test } from "bun:test";
import { createLimit } from "./limit.ts";

test("runs at most the given number of jobs at once, in order, also after one fails", async () => {
  const limit = createLimit(3);
  const started: number[] = [];
  let running = 0;
  let most = 0;

  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, job) =>
      limit(async () => {
        started.push(job);
        most = Math.max(most, ++running);
        await Bun.sleep(1);
        running--;
        if (job === 1) throw new Error("broken");
        return job;
      }),
    ),
  );

  expect(most).toBe(3);
  expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
  expect(await limit(() => Promise.resolve("free"))).toBe("free");
});
