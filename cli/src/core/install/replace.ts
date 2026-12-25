import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { writeFiles, type SkillFile } from "../skill/files.ts";
import { tildify } from "../paths.ts";
import { identityOf, present, type Identity } from "./target.ts";

export class RecoveryError extends Error {
  constructor(
    cause: unknown,
    target: string,
    readonly recovery: string,
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `${reason}\nThe previous files are in ${tildify(recovery)}. Move them to ${tildify(target)} to restore the skill.`,
      { cause },
    );
  }
}

// Judges the previous directory after the move, when a save by path can no longer reach it.
export type PreviousCheck = (previous: string) => Promise<boolean>;

export const checkOf = (managed: boolean | PreviousCheck): PreviousCheck | undefined =>
  typeof managed === "function" ? managed : undefined;

export interface Written {
  identity: Identity | undefined;
  // A work directory that could not be removed.
  leftover?: string | undefined;
}

const discard = (work: string): Promise<string | undefined> =>
  rm(work, { recursive: true, force: true }).then(
    () => undefined,
    () => work,
  );

// The work directory sits beside the target so every rename stays on one filesystem.
const workBeside = async (target: string): Promise<string> => {
  await mkdir(dirname(target), { recursive: true });
  return mkdtemp(join(dirname(target), `.${basename(target)}.niksi-`));
};

const prepare = async (target: string, files: SkillFile[]): Promise<string> => {
  const work = await workBeside(target);
  try {
    await writeFiles(join(work, "new"), files);
  } catch (e) {
    await discard(work);
    throw e;
  }
  return work;
};

// A rename would overwrite a link or a file that took the place meanwhile.
const putBack = async (previous: string, target: string, cause: unknown): Promise<void> => {
  if (present(target)) throw new RecoveryError(cause, target, previous);
  await rename(previous, target).catch(() => {
    throw new RecoveryError(cause, target, previous);
  });
};

const swap = async (
  target: string,
  work: string,
  check: PreviousCheck | undefined,
): Promise<void> => {
  const prepared = join(work, "new");
  if (!present(target)) {
    await rename(prepared, target);
    return;
  }
  const previous = join(work, "old");
  await rename(target, previous);
  try {
    if (check && !(await check(previous))) {
      throw new Error(
        `${tildify(target)} changed after niksi checked it, so niksi kept it.\nRun the command again.`,
      );
    }
    await rename(prepared, target);
  } catch (e) {
    await putBack(previous, target, e);
    throw e;
  }
};

export const replaceDir = async (
  target: string,
  files: SkillFile[],
  check?: PreviousCheck,
): Promise<Written> => {
  const work = await prepare(target, files);
  const identity = await identityOf(join(work, "new"));
  try {
    await swap(target, work, check);
  } catch (e) {
    if (!(e instanceof RecoveryError)) await discard(work);
    throw e;
  }
  return { identity, leftover: await discard(work) };
};

export interface Aside {
  path: string;
  restore: (cause: unknown) => Promise<void>;
  // Resolves to the work directory when it could not be removed.
  discard: () => Promise<string | undefined>;
}

// Takes a directory or a link away from its path without deleting it.
export const setAside = async (target: string): Promise<Aside> => {
  const work = await workBeside(target);
  const path = join(work, "old");
  try {
    await rename(target, path);
  } catch (e) {
    await discard(work);
    throw e;
  }
  return {
    path,
    restore: async (cause) => {
      await putBack(path, target, cause);
      await discard(work);
    },
    discard: () => discard(work),
  };
};
