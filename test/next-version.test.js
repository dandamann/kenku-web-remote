import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { classify, highestTag, nextVersion } from "../scripts/next-version.mjs";

const c = (subject, body = "") => ({ subject, body });

test("highestTag compares numbers, not text, and ignores other tags", () => {
  assert.equal(highestTag(["v1.9.0", "v1.10.0", "v1.2.0"]), "v1.10.0");
  assert.equal(highestTag(["v2.0.0", "v10.0.0", "latest", "v1.0.0-rc1", "1.0.0", "v3"]), "v10.0.0");
  assert.equal(highestTag([]), null);
  assert.equal(highestTag(["nope"]), null);
});

test("classify reads Conventional Commit messages", () => {
  const cases = [
    ["feat: add a thing", "minor"],
    ["feat(ui): add a thing", "minor"],
    ["fix: correct it", "patch"],
    ["fix(ui): correct it", "patch"],
    ["perf: faster", "patch"],
    ["refactor: tidy", "patch"],
    ["build: bump node", "patch"],
    ["revert: undo it", "patch"],
    ["feat!: new login", "major"],
    ["fix(api)!: changed response", "major"],
    ["docs: readme", null],
    ["ci: workflow", null],
    ["chore: deps", null],
    ["test: more", null],
    ["style: spaces", null],
    ["Update the readme", "patch"], // not in the usual style, so it isn't lost
    ["Merge pull request #4 from x/y", "patch"],
    ["wip: something", "patch"], // unknown type
    ["feat: x [skip release]", null],
    ["Feat: capitalised", "minor"],
  ];
  for (const [subject, expected] of cases) assert.equal(classify(c(subject)), expected, subject);
  assert.equal(classify(c("fix: x", "Details.\n\nBREAKING CHANGE: removes the old setting")), "major");
  assert.equal(classify(c("fix: x", "BREAKING-CHANGE: also works")), "major");
  assert.equal(classify(c("fix: x", "mentions BREAKING CHANGE: mid-line only")), "patch");
  assert.equal(classify(c("fix: x", "Please [skip release] for this one")), null);
});

test("nextVersion takes the biggest bump and resets lower numbers", () => {
  assert.deepEqual(nextVersion("v1.2.3", [c("fix: a")]), { release: true, version: "1.2.4", bump: "patch" });
  assert.deepEqual(nextVersion("v1.2.3", [c("fix: a"), c("feat: b"), c("docs: c")]), { release: true, version: "1.3.0", bump: "minor" });
  assert.deepEqual(nextVersion("v1.2.3", [c("feat: a"), c("fix!: b")]), { release: true, version: "2.0.0", bump: "major" });
  assert.deepEqual(nextVersion("v1.9.9", [c("feat: a")]).version, "1.10.0");
  assert.deepEqual(nextVersion("v1.2.3", [c("docs: a"), c("ci: b"), c("chore: c")]), { release: false, version: null, bump: null });
  assert.deepEqual(nextVersion("v1.2.3", []), { release: false, version: null, bump: null });
  assert.deepEqual(nextVersion(null, [c("feat: first")]), { release: true, version: "1.0.0", bump: "minor" });
  assert.equal(nextVersion(null, [c("docs: only")]).release, false);
});

test("the script reads a real git history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nextver-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  const commit = (message) => git("commit", "-q", "--allow-empty", "-m", message);
  const script = fileURLToPath(new URL("../scripts/next-version.mjs", import.meta.url));
  const run = () => execFileSync(process.execPath, [script, "--dry-run"], { cwd: dir, encoding: "utf8" });

  commit("docs: nothing releasable yet");
  assert.match(run(), /Latest tag: none/);
  assert.match(run(), /No release needed/);
  commit("feat: the first feature");
  assert.match(run(), /Next release: v1\.0\.0/);

  git("tag", "v1.0.0");
  git("tag", "v0.9.0", "HEAD~1"); // an older tag must not be picked
  assert.match(run(), /Latest tag: v1\.0\.0\. Commits since: 0/);
  assert.match(run(), /No release needed/);

  commit("ci: tweak workflow");
  assert.match(run(), /No release needed/);
  commit("fix: a bug\n\nLonger explanation of the bug.");
  assert.match(run(), /Next release: v1\.0\.1 \(patch\)/);
  commit("feat(ui): a button");
  assert.match(run(), /Next release: v1\.1\.0 \(minor\)/);
  commit("refactor: rework\n\nBREAKING CHANGE: setting renamed");
  assert.match(run(), /Next release: v2\.0\.0 \(major\)/);
});
