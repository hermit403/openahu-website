import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parsePage, published, updatePage } from "./sync-changelog.mjs";

const page =
  "简介\n<!-- android:releases -->\n\n<!-- /android:releases -->\n历史\n### v3.2.1\n\n1. 旧记录";
const stable = {
  platform: "Android",
  versionName: "3.5.1",
  versionCode: 305005,
  releaseBranch: "master",
  releaseCommit: "a".repeat(40),
  body: "Patch 3.5.0-3.5.1\r\n\r\n强制更新\r\nadd:\r\n- 新功能\r\nfix:\r\n修复登录",
};
const beta = {
  ...stable,
  versionName: "3.5.2-beta1",
  versionCode: 305006,
  body: "注意：您当前的更新通道为beta通道\n- 日程页优化\n\n祝好",
};

test("renders numbered stable notes in numeric order and preserves unmanaged content", () => {
  const next = updatePage(page, [
    { ...stable, versionName: "3.5.10" },
    stable,
    { ...stable, versionName: "3.5.2" },
  ]);
  assert.deepEqual(next.match(/^### v.*$/gm), [
    "### v3.5.10",
    "### v3.5.2",
    "### v3.5.1",
    "### v3.2.1",
  ]);
  assert.ok(next.includes("### v3.5.1\n\n1. 强制更新\n2. 新功能\n3. 修复登录"));
  assert.ok(next.startsWith("简介\n") && next.endsWith("1. 旧记录"));
  assert.equal(updatePage(next, [stable]), next);
});

test("same-version hotfix replaces one section and stale input cannot downgrade it", () => {
  const first = updatePage(page, [stable]);
  const patch = {
    ...stable,
    versionCode: 305007,
    releaseCommit: "b".repeat(40),
    body: "修复课表",
  };
  const next = updatePage(first, [patch]);
  assert.equal(next.match(/^### v3\.5\.1$/gm).length, 1);
  assert.ok(!next.includes("新功能") && next.includes("1. 修复课表"));
  const entry = parsePage(next).entries.get(stable.versionName);
  assert.equal(entry.releaseCommit, patch.releaseCommit);
  assert.equal(entry.versionCode, patch.versionCode);
  assert.equal(updatePage(next, [stable, patch]), next);
});

test("beta appears separately and retires on promotion", () => {
  const next = updatePage(page, [stable, beta]);
  assert.match(
    next,
    /<summary>抢先体验 · v3.5.2-beta1<\/summary>\n\n1. 日程页优化\n\n<\/details>/,
  );
  assert.doesNotMatch(next, /### v3.5.2-beta|祝好/);
  assert.doesNotMatch(
    updatePage(next, [
      { ...stable, versionName: "3.5.2", versionCode: 305007 },
    ]),
    /抢先体验/,
  );
});

test("rejects malformed data, damaged boundaries and duplicates", () => {
  for (const invalid of [
    { versionCode: 0 },
    { releaseBranch: "<script>" },
    { versionName: "3.4" },
    { releaseCommit: "abc" },
    { body: "\nfix:\n" },
    { platform: "iOS" },
    { versionName: "3.2.1" },
  ]) {
    assert.throws(() => updatePage(page, [{ ...stable, ...invalid }]));
  }
  assert.throws(() => updatePage(page + page, [stable]));
  assert.throws(() => updatePage(page.replace("android:", "other:"), [stable]));
  assert.throws(() =>
    updatePage(page.replace("\n\n", "\n手工文字\n"), [stable]),
  );
});

test("release text cannot inject headings, HTML or Markdown links", () => {
  const next = updatePage(page, [
    {
      ...stable,
      body: "<script>bad()</script>\n### v8.1.1\n![x](file:///tmp)\n<!-- /android:releases -->",
    },
  ]);
  assert.doesNotMatch(next, /<script>|### v8|!\[x\]/);
  assert.equal(parsePage(next).entries.size, 1);
});

const release = {
  tag_name: "v3.5.1",
  target_commitish: stable.releaseCommit,
  prerelease: false,
  published_at: "2026-12-10T14:35:40Z",
  body: stable.body,
};
const run = {
  head_sha: stable.releaseCommit,
  head_branch: "master",
  conclusion: "success",
  run_started_at: "2026-12-10T13:40:04Z",
  updated_at: "2026-12-10T14:35:50Z",
};
const commit = {
  author: { login: "github-actions[bot]" },
  commit: {
    committer: { date: "2026-12-10T14:35:33Z" },
    message: "chore(release): sync version 3.5.1 (305005)",
  },
};
const api = (runs, commits) => async (path) => {
  if (path.startsWith("releases?")) return [{ draft: true }, release];
  if (path.startsWith("actions/")) return { workflow_runs: runs };
  if (path.startsWith("commits?")) return commits;
  throw new Error(path);
};

test("derives build SHA and versionCode from the matching successful release run only", async () => {
  const previous = {
    ...commit,
    commit: { ...commit.commit, committer: { date: "2026-12-01T00:00:00Z" } },
  };
  assert.deepEqual(await published(new Map(), api([run], [previous, commit])), [
    stable,
  ]);
  await assert.rejects(published(new Map(), api([], [])), /成功发布/);
  await assert.rejects(
    published(new Map(), api([run], [previous])),
    /版本回写/,
  );
  await assert.rejects(
    published(new Map(), api([run], [commit, commit])),
    /唯一/,
  );
});

test("a verified manual hotfix survives a repeated GitHub import", async () => {
  const next = updatePage(page, [
    { ...stable, manual: true, body: "修复登录" },
  ]);
  const changes = await published(parsePage(next).entries, api([], []));
  assert.equal(updatePage(next, changes), next);
});

test("checked-in changelog round trips without network access", async () => {
  const text = await readFile("src/content/projects/ahutong.md", "utf8");
  assert.equal(updatePage(text, []), text);
});
