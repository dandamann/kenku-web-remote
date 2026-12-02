// Works out the next release number from commit messages, for the release workflow.
//
//   node scripts/next-version.mjs [--dry-run]
//
// Commits since the latest vX.Y.Z tag decide the bump (Conventional Commits style):
//   feat: ...              -> minor    1.2.3 -> 1.3.0
//   fix:, perf:, refactor:, revert:, build:, or no prefix -> patch    1.2.3 -> 1.2.4
//   feat!: ... or a "BREAKING CHANGE:" line in the message -> major    1.2.3 -> 2.0.0
//   docs:, ci:, chore:, test:, style:, or "[skip release]" -> no release by themselves
// With no tags yet, the first release is 1.0.0.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const PATCH_TYPES = ["fix", "perf", "refactor", "revert", "build"];
const QUIET_TYPES = ["docs", "ci", "chore", "test", "style"];
const RANK = { patch: 1, minor: 2, major: 3 };

const parts = (tag) => TAG.exec(tag).slice(1).map(Number);

export function highestTag(tags) {
  return tags
    .filter((tag) => TAG.test(tag))
    .sort((a, b) => {
      const [x, y] = [parts(a), parts(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    })
    .at(-1) ?? null;
}

// "major" | "minor" | "patch", or null if this commit alone wouldn't need a release.
export function classify({ subject, body = "" }) {
  if (/\[skip release\]/i.test(`${subject}\n${body}`)) return null;
  const match = /^(\w+)(?:\([^)]*\))?(!)?:\s/.exec(subject);
  if (match?.[2] || /^BREAKING[ -]CHANGE:/m.test(body)) return "major";
  if (!match) return "patch"; // not in the usual style: release rather than lose a change
  const type = match[1].toLowerCase();
  if (type === "feat") return "minor";
  if (QUIET_TYPES.includes(type)) return null;
  return "patch"; // fix, perf, refactor, revert, build, or anything unknown
}

export function nextVersion(latestTag, commits) {
  const bumps = commits.map(classify).filter(Boolean);
  if (bumps.length === 0) return { release: false, version: null, bump: null };
  const bump = bumps.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
  if (!latestTag) return { release: true, version: "1.0.0", bump };
  const [major, minor, patch] = parts(latestTag);
  const version = { major: [major + 1, 0, 0], minor: [major, minor + 1, 0], patch: [major, minor, patch + 1] }[bump];
  return { release: true, version: version.join("."), bump };
}

function main() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const latest = highestTag(git("tag", "--list", "v*").split("\n").filter(Boolean));
  const log = git("log", latest ? `${latest}..HEAD` : "HEAD", "--format=%s%x1f%b%x1e");
  const commits = log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject, body = ""] = entry.split("\x1f");
      return { subject: subject.trim(), body };
    });
  const result = nextVersion(latest, commits);

  console.log(`Latest tag: ${latest ?? "none"}. Commits since: ${commits.length}.`);
  for (const c of commits) console.log(`  ${(classify(c) ?? "none").padEnd(6)} ${c.subject}`);
  console.log(result.release ? `Next release: v${result.version} (${result.bump})` : "No release needed.");

  if (process.argv.includes("--dry-run")) return;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `released=${result.release}\nversion=${result.version ?? ""}\nbump=${result.bump ?? ""}\n`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
