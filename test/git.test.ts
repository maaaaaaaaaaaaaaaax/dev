import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { git, gitState, packagesOf, remoteSlug, startRef, stateChange } from "../src/git.js";

describe("remoteSlug", () => {
  test.each([
    ["git@github.com:owner/repo.git", "owner/repo"],
    ["https://github.com/owner/repo.git", "owner/repo"],
    ["https://github.com/owner/repo", "owner/repo"],
    ["", ""],
  ])("%s", (url, slug) => expect(remoteSlug(url)).toBe(slug));
});

describe("packagesOf", () => {
  test("finds packages and extensions, adds root when it has a package.json", () => {
    const files = ["packages/a/src/x.ts", "packages/extensions/b/y.ts", "README.md"];
    expect(packagesOf(files, true)).toEqual([".", "packages/a", "packages/extensions/b"]);
    expect(packagesOf(files, false)).toEqual(["packages/a", "packages/extensions/b"]);
    expect(packagesOf([], true)).toEqual([]);
  });
});

describe("startRef", () => {
  const project = {
    repo: "/r",
    baseBranch: "main",
    baseRef: "origin/main",
    slug: "",
    hasOrigin: true,
  };
  test("stacks on a feature branch", () => expect(startRef(project, "feat-a")).toBe("feat-a"));
  test("starts fresh from the default branch", () =>
    expect(startRef(project, "main")).toBe("origin/main"));
  test("starts fresh from a detached HEAD", () =>
    expect(startRef(project, "")).toBe("origin/main"));
  test("uses the local base without origin", () =>
    expect(startRef({ ...project, hasOrigin: false }, "main")).toBe("main"));
});

describe("stateChange", () => {
  const before = ["HEAD feat@aaa", "origin/feat aaa", "origin/main bbb"];
  test("nothing changed", () => expect(stateChange(before, [...before])).toBe(""));
  test("HEAD moved", () =>
    expect(stateChange(before, ["HEAD feat@ccc", ...before.slice(1)])).toBe(
      "HEAD feat@aaa -> feat@ccc",
    ));
  test("remote ref moved", () =>
    expect(stateChange(before, ["HEAD feat@aaa", "origin/feat ccc", "origin/main bbb"])).toBe(
      "origin/feat aaa -> ccc",
    ));
  test("remote ref added and removed", () =>
    expect(stateChange(before, ["HEAD feat@aaa", "origin/feat aaa", "origin/new ddd"])).toBe(
      "origin/main bbb -> (gone), origin/new (new) -> ddd",
    ));
});

describe("gitState", () => {
  test("a push moves a remote ref and shows up as a change", () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-git-state-"));
    try {
      git(dir, "init", "--quiet", "--bare", "remote.git");
      git(dir, "clone", "--quiet", "remote.git", "work");
      const work = join(dir, "work");
      const commit = (message: string) =>
        git(
          work,
          ...["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"],
          ...["commit", "--quiet", "--allow-empty", "-m", message],
        );
      commit("one");
      const branch = git(work, "branch", "--show-current");
      const start = gitState(work);
      expect(stateChange(start, gitState(work))).toBe("");

      git(work, "push", "--quiet", "origin", "HEAD");
      const pushed = gitState(work);
      expect(stateChange(start, pushed)).toMatch(
        new RegExp(`^origin/${branch} \\(new\\) -> \\w+$`),
      );

      commit("two");
      expect(stateChange(pushed, gitState(work))).toMatch(/^HEAD /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
