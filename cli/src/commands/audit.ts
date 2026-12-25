import { loadLock, type LoadedLockfile } from "../core/install/lockfile.ts";
import {
  installedPaths,
  installedSkills,
  locationOf,
  locationPresent,
  type InstalledSkill,
} from "../core/install/destination.ts";
import { resolveScope, scopeFlag, type ScopeOptions } from "../core/install/scope.ts";
import type { Scope } from "../core/paths.ts";
import { PROJECT_CONFIG_NAME, readProjectConfig } from "../core/project-config.ts";
import {
  CRITICAL_EXIT,
  markAccepted,
  markDenyWarn,
  runScanners,
  type Finding,
} from "../core/scan/index.ts";
import { rank } from "../core/scan/severity.ts";
import { readDirFiles, type SkillFile } from "../core/skill/files.ts";
import { integrityOf } from "../core/skill/integrity.ts";
import {
  auditLastLine,
  cleanCountLine,
  groupAudited,
  renderAuditBlock,
  type AuditGroups,
} from "../ui/audit-report.ts";
import type { CommandHelp } from "../ui/help.ts";
import { intro, outro, noteInFrame } from "../ui/prompt.ts";
import { logBySeverity, logFindings, logInfo, logSkillError, logWarn } from "../ui/report.ts";
import { emptyScopeMessage, reportDisabled } from "../ui/status.ts";
import { joinText, safe, skillName, tildify } from "../ui/style.ts";
import { log } from "../ui/log.ts";

export const help: CommandHelp = {
  description:
    "Scan installed skills with the current rules. Exits 1 on warn findings, or when none of the recorded skills is installed, and 3 on critical findings that the lockfile does not accept. When niksi.json sets policy.denyWarn, warn findings exit 3.",
  examples: ["$ nik audit", "$ nik audit -g", "$ nik audit --json"],
};

interface AuditOptions extends ScopeOptions {
  json?: boolean;
  verbose?: boolean;
}

interface Scanned {
  name: string;
  skill: InstalledSkill;
  findings: Finding[];
  // The entry accepts rules, but the files on disk are not the content it accepted them for.
  modified: boolean;
}

interface Audit {
  scanned: Scanned[];
  missing: string[];
  disabled: string[];
  failed: number;
}

const deniesWarn = (scanned: Scanned[]): boolean =>
  scanned.some(({ findings }) => findings.some(({ deniedBy }) => deniedBy !== undefined));

// Copies with the same content give the same findings, so scan each distinct content once.
const scanCopies = (name: string, contents: SkillFile[][]): Finding[] => {
  const findings = contents.flatMap((files) => runScanners({ name, files }));
  return [...new Map(findings.map((found) => [JSON.stringify(found), found])).values()].toSorted(
    (a, b) => rank(b.severity) - rank(a.severity),
  );
};

const scanSkill = (
  skill: InstalledSkill,
  copies: SkillFile[][],
  denyWarn: boolean | undefined,
): Scanned => {
  const contents = new Map(copies.map((files) => [integrityOf(files), files]));
  const findings = markDenyWarn(scanCopies(skill.name, [...contents.values()]), denyWarn);
  const recorded = skill.review?.acceptedRules ?? [];
  if (recorded.length > 0 && [...contents.keys()].some((sum) => sum !== skill.integrity)) {
    return { name: skill.name, skill, findings, modified: true };
  }
  return { name: skill.name, skill, findings: markAccepted(findings, recorded), modified: false };
};

const auditLock = async (
  { lock }: LoadedLockfile,
  scope: Scope,
  denyWarn: boolean | undefined,
): Promise<Audit> => {
  const audit: Audit = { scanned: [], missing: [], disabled: [], failed: 0 };
  for (const skill of installedSkills(lock)) {
    if (skill.disabled) {
      audit.disabled.push(skill.name);
      continue;
    }
    try {
      if (!locationPresent(await locationOf(skill, scope))) {
        audit.missing.push(skill.name);
        continue;
      }
      const paths = await installedPaths(skill, scope);
      audit.scanned.push(scanSkill(skill, await Promise.all(paths.map(readDirFiles)), denyWarn));
    } catch (cause) {
      logSkillError(skill.name, cause);
      audit.failed += 1;
    }
  }
  return audit;
};

const setExitCode = (
  { scanned, missing, failed }: Audit,
  { warn, critical }: AuditGroups,
): void => {
  const nothingScanned = scanned.length === 0 && missing.length > 0;
  if (critical.length > 0 || deniesWarn(scanned)) process.exitCode = CRITICAL_EXIT;
  else if (failed > 0 || warn.length > 0 || nothingScanned) process.exitCode = 1;
};

export const run = async (options: AuditOptions): Promise<void> => {
  if (options.json) return runJson(options);

  const scope = resolveScope(options, noteInFrame) ?? "project";
  const loaded = await loadLock(scope);
  const { policy } = await readProjectConfig(scope);
  intro("nik audit");
  if (Object.keys(loaded.lock.skills).length === 0) {
    outro(await emptyScopeMessage(scope));
    return;
  }

  log.step(safe`Scanning installed skills (${tildify(loaded.file)})`);
  const audit = await auditLock(loaded, scope, policy?.denyWarn);
  const groups = groupAudited(audit.scanned);
  if (options.verbose) reportEvery(groups, scope);
  else reportFlagged(groups, scope);
  reportSkipped(audit, scope);
  reportRemedy(audit, groups, scope);
  setExitCode(audit, groups);
  outro(
    auditLastLine(groups, scope, {
      disabled: audit.disabled.length,
      missing: audit.missing.length,
      failed: audit.failed,
    }),
  );
};

const warnModified = ({ name, modified }: Scanned, scope: Scope): void => {
  if (!modified) return;
  logWarn(
    safe`${skillName(name)}: modified, so no critical finding is accepted.\nRun \`nik install${scopeFlag(scope)}\` to restore the reviewed files.`,
  );
};

const reportEvery = (groups: AuditGroups<Scanned>, scope: Scope): void => {
  for (const scanned of [...groups.clean, ...groups.accepted, ...groups.warn, ...groups.critical]) {
    logFindings(scanned.name, scanned.findings);
    warnModified(scanned, scope);
  }
};

const reportFlagged = (groups: AuditGroups<Scanned>, scope: Scope): void => {
  const folded = cleanCountLine(groups);
  if (folded !== undefined) log.success(folded);
  for (const scanned of [...groups.clean, ...groups.accepted]) warnModified(scanned, scope);
  for (const scanned of [...groups.warn, ...groups.critical]) {
    logBySeverity(renderAuditBlock(scanned), scanned.findings);
    warnModified(scanned, scope);
  }
};

const reportSkipped = ({ missing, disabled }: Audit, scope: Scope): void => {
  if (missing.length > 0) {
    log.info(
      safe`${missing.length} missing: ${joinText(missing.map(skillName))}\nRun \`nik install${scopeFlag(scope)}\`, then audit again.`,
    );
  }
  reportDisabled(disabled, scope);
};

const reportRemedy = ({ scanned }: Audit, { warn, critical }: AuditGroups, scope: Scope): void => {
  if (warn.length + critical.length === 0) return;
  if (deniesWarn(scanned)) {
    log.info(`${PROJECT_CONFIG_NAME} sets policy.denyWarn, so warn findings fail the audit.`);
  }
  log.info(
    `Read the flagged files. Run \`nik disable${scopeFlag(scope)}\` or \`nik remove${scopeFlag(scope)}\` to stop agents loading a skill.`,
  );
};

const runJson = async (options: AuditOptions): Promise<void> => {
  const scope = resolveScope(options, logInfo) ?? "project";
  const loaded = await loadLock(scope);
  const { policy } = await readProjectConfig(scope);
  const audit = await auditLock(loaded, scope, policy?.denyWarn);
  setExitCode(audit, groupAudited(audit.scanned));
  console.log(
    JSON.stringify(
      {
        scope,
        lockfile: loaded.file,
        skills: audit.scanned.map(({ skill, findings }) => ({
          name: skill.name,
          source: skill.source,
          path: skill.path,
          integrity: skill.integrity,
          findings: findings.map(({ hint: _hint, phrase: _phrase, ...found }) => found),
        })),
        missing: audit.missing,
        disabled: audit.disabled,
      },
      null,
      2,
    ),
  );
};
