import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const project = "src/content/projects/ahutong.md";
const repo = "OpenAHU/AHUTong-Android";
const start = "<!-- android:releases -->";
const end = "<!-- /android:releases -->";
const version = /^\d+\.\d+\.\d+(?:-beta\d+)?$/;
const sha = /^[0-9a-f]{40}$/;
const newest = (a, b) =>
  b.versionName.localeCompare(a.versionName, "en", { numeric: true });

function notes(body) {
  if (typeof body !== "string") throw new Error("缺少发布说明");
  // Beta releases often include a greeting after the bulleted changes.
  const lines = body.split(/\r?\n/);
  const betaList =
    body.includes("您当前的更新通道为beta通道") &&
    lines.some((line) => /^\s*[-*+]\s+/.test(line));
  const items = lines
    .filter((line) => !betaList || /^\s*[-*+]\s+/.test(line))
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
        .trim(),
    )
    .filter(
      (line) =>
        line &&
        !line.startsWith("注意：您当前的更新通道为beta通道") &&
        !/^(?:(?:patch|minor|major)\s+[\dv. -]+|(?:add|fix)[:：])$/i.test(line),
    );
  if (!items.length) throw new Error("缺少有效的更新说明");
  // Treat release text as data, including embedded HTML and Markdown links.
  return items
    .map((line, i) => {
      const safe = line
        .replace(
          /\[Link\]\((https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\)/gi,
          "$1",
        )
        .replace(/[&<>\\\x60*_[\]{}#!|~]/g, (ch) => `&#${ch.charCodeAt(0)};`);
      return `${i + 1}. ${safe}`;
    })
    .join("\n");
}

function validate({
  platform,
  versionName,
  versionCode,
  releaseBranch,
  releaseCommit,
}) {
  if (
    platform !== "Android" ||
    typeof versionName !== "string" ||
    !version.test(versionName) ||
    !Number.isSafeInteger(versionCode) ||
    versionCode <= 0 ||
    typeof releaseBranch !== "string" ||
    !/^(?:master|develop|release\/\d+\.\d+\.\d+)$/.test(releaseBranch) ||
    typeof releaseCommit !== "string" ||
    !sha.test(releaseCommit)
  )
    throw new Error("Android 发布元数据不完整或格式无效");
}

export function parsePage(text) {
  const parts = text.split(start);
  const tail = parts[1]?.split(end);
  if (parts.length !== 2 || tail.length !== 2 || parts[0].includes(end)) {
    throw new Error("找不到唯一的 Android 日志区间");
  }
  const entries = new Map();
  const blocks = tail[0].trim().split(/^<!-- release /m);
  if (blocks.shift()) throw new Error("同步区内含有无法识别的内容");
  for (const block of blocks) {
    const [json, content, extra] = block.split(" -->\n");
    const meta = JSON.parse(json);
    validate(meta);
    if (
      extra !== undefined ||
      !content?.trim() ||
      entries.has(meta.versionName)
    )
      throw new Error("重复或空白的版本记录");
    entries.set(meta.versionName, { ...meta, content: content.trim() });
  }
  return { before: parts[0] + start, after: end + tail[1], entries };
}

export function updatePage(text, releases) {
  const { before, after, entries } = parsePage(text);
  for (const release of releases) {
    const {
      platform,
      versionName,
      versionCode,
      releaseBranch,
      releaseCommit,
      body,
    } = release;
    validate(release);
    const previous = entries.get(versionName);
    if (previous && versionCode < previous.versionCode) continue;
    const list = notes(body);
    const content = versionName.includes("-beta")
      ? `<details>\n<summary>抢先体验 · v${versionName}</summary>\n\n${list}\n\n</details>`
      : `### v${versionName}\n\n${list}`;
    entries.set(versionName, {
      platform,
      versionName,
      versionCode,
      releaseBranch,
      releaseCommit,
      ...(release.manual === true && { manual: true }),
      content,
    });
  }
  const values = [...entries.values()];
  const stable = values
    .filter((v) => !v.versionName.includes("-"))
    .sort(newest);
  if (!stable.length) throw new Error("没有可用的正式版本");
  const preview = values
    .filter(
      (v) =>
        v.versionName.includes("-") &&
        v.versionCode > stable[0].versionCode &&
        v.versionName
          .split("-")[0]
          .localeCompare(stable[0].versionName, "en", { numeric: true }) > 0,
    )
    .sort((a, b) => b.versionCode - a.versionCode)
    .slice(0, 1);
  const blocks = [...preview, ...stable].map(
    ({ content, ...meta }) =>
      `<!-- release ${JSON.stringify(meta)} -->\n${content}`,
  );
  const result = [before, ...blocks, after].join("\n\n");
  const headings = result.match(/^### v[\d.]+$/gm) ?? [];
  if (new Set(headings).size !== headings.length)
    throw new Error("更新后存在重复版本，请检查历史记录");
  return result;
}

async function github(path) {
  const url = `https://api.github.com/repos/${repo}/${path}`;
  const request = () =>
    fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  let response = await request();
  if (
    response.status === 403 ||
    response.status === 429 ||
    response.status >= 500
  ) {
    if (
      response.headers.get("x-ratelimit-remaining") === "0" ||
      response.headers.has("retry-after")
    ) {
      throw new Error("GitHub API 已限流，请稍后重试");
    }
    await delay(2000);
    response = await request();
  }
  if (!response.ok)
    throw new Error(`GitHub ${path} 返回 HTTP ${response.status}`);
  return response.json();
}

// The tagged commit is the build input. The later version-sync commit
// contains the actual versionCode used by the publishing workflow.
export async function published(entries, get = github) {
  const candidates = [];
  for (let page = 1; ; page++) {
    const releases = await get(`releases?per_page=100&page=${page}`);
    for (const r of releases) {
      if (r.draft || !r.published_at) continue;
      const versionName = r.tag_name.slice(1);
      if (
        !r.tag_name.startsWith("v") ||
        !version.test(versionName) ||
        r.prerelease !== versionName.includes("-beta") ||
        !sha.test(r.target_commitish)
      ) {
        throw new Error("发布的标签、渠道或构建提交无法核实");
      }
      candidates.push({
        versionName,
        releaseCommit: r.target_commitish,
        body: r.body,
      });
    }
    if (releases.length < 100) break;
  }

  const stable = candidates
    .filter((r) => !r.versionName.includes("-"))
    .sort(newest);
  if (!stable.length) throw new Error("GitHub 未返回正式版本");
  const beta = candidates
    .filter((r) => r.versionName.includes("-"))
    .sort(newest)[0];
  if (
    beta &&
    beta.versionName
      .split("-")[0]
      .localeCompare(stable[0].versionName, "en", { numeric: true }) > 0
  )
    stable.unshift(beta);
  const changes = [];
  let commits;
  for (const item of stable) {
    const { versionName, releaseCommit } = item;
    const known = entries.get(versionName);
    if (known?.releaseCommit === releaseCommit) {
      if (!known.manual) changes.push({ ...known, body: item.body });
      continue;
    }
    const runs = await get(
      `actions/workflows/publish.yml/runs?head_sha=${releaseCommit}&status=success`,
    );
    const run = runs.workflow_runs.find(
      (r) => r.head_sha === releaseCommit && r.conclusion === "success",
    );
    if (!run) throw new Error(`v${versionName} 找不到对应的成功发布任务`);
    commits ??= await get("commits?path=app/build.gradle.kts&per_page=100");
    const matches = commits.filter(
      (c) =>
        c.author?.login === "github-actions[bot]" &&
        c.commit.committer.date >= run.run_started_at &&
        c.commit.committer.date <= run.updated_at &&
        c.commit.message.startsWith(
          `chore(release): sync version ${versionName} (`,
        ),
    );
    const code =
      matches.length === 1 && matches[0].commit.message.match(/\((\d+)\)$/);
    if (!code)
      throw new Error(
        `v${versionName} 找不到唯一的版本回写记录，请核对发布任务 ${run.id}`,
      );
    changes.push({
      ...item,
      platform: "Android",
      versionCode: Number(code[1]),
      releaseBranch: run.head_branch,
    });
  }
  return changes;
}

async function sync() {
  const args = process.argv.slice(2);
  const text = await readFile(project, "utf8");
  const { entries } = parsePage(text);
  let releases;
  if (!args.length) releases = await published(entries);
  else if (args.length === 2 && args[0] === "--file")
    releases = [
      { ...JSON.parse(await readFile(args[1], "utf8")), manual: true },
    ];
  else throw new Error("用法: pnpm sync:changelog [--file release.json]");
  const next = updatePage(text, releases);
  if (next === text) return console.log("Android 更新日志已同步");
  await writeFile(project, next);
  console.log(`已更新 ${project}，请运行 pnpm verify 并通过 PR 提交`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  sync().catch((error) => {
    if (error instanceof SyntaxError)
      error = new Error("发布元数据不是有效的 JSON");
    console.error(`官网日志同步失败，不影响客户端发布结果。${error.message}`);
    process.exitCode = 1;
  });
}
