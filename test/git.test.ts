import { describe, expect, test } from "vitest";
import { packagesOf, remoteSlug, startRef } from "../src/git.js";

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
