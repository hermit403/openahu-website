# OpenAHU

OpenAHU 官方网站

[![Tech Stack](https://skillicons.dev/icons?i=astro,react,ts,tailwind,vite,pnpm&theme=light)](https://skillicons.dev)

## Development

需要 Node.js `>=22.12.0` 与 pnpm `11.23.0`。

```bash
pnpm install
pnpm dev
```

提交前运行完整校验：

```bash
pnpm verify
```

## Add new content

- 团队成员：复制 `src/content/team/_template.md`，填写内容并设置 `published: true`。
- 项目：在 `src/content/projects/` 中新增 Markdown；技术图标由名称在构建期生成。

## 安大通

项目页提供 Android 下载、iOS TestFlight 邀请和更新日志。邀请链接在 `src/config/ahutong.ts` 维护。原申请页和日志页分别跳转到 iOS 安装说明和项目页的更新日志。

### 同步 Android 更新日志

```bash
pnpm sync:changelog
git diff -- src/content/projects/ahutong.md
pnpm verify
```

脚本只读 [Android Releases](https://github.com/OpenAHU/AHUTong-Android/releases)。它按构建提交匹配成功的 `publish.yml` 任务，从同一任务时间段内的版本回写提交读取 `versionCode`。缺少或冲突的记录会中止写入，客户端发布结果不受影响。无需签名文件、部署凭据或跨仓库令牌。

- `src/content/projects/ahutong.md` 的 `android:releases` 标记内由脚本维护，从 v3.4.8 起按版本倒序排列。最新预览版单独显示。历史记录与其他平台内容放在标记外。
- 同名热修复会更新原条目，较小的版本代码不会覆盖新记录。已核验的特殊发布可用 `pnpm sync:changelog --file /path/to/release.json` 单独导入。JSON 仅需字符串 `platform`（Android）、`versionName`、`releaseBranch`、`releaseCommit`（40 位 SHA）、`body`（用户可见说明）和整数 `versionCode`。同一提交的手工记录优先，勿传入私密配置。
- `Check AHUTong changelog` 每六小时或手动执行。检测到差异后构建并生成 `ahutong-changelog` 补丁，保留 14 天。维护者从最新 main 创建分支，执行上述命令或审阅后运行 `git apply ahutong.patch`，只提交项目 Markdown 并手动发起 PR。合并前确认 CI 通过。工作流没有写入或审批权限。

## Docs

- [架构说明](docs/architecture.md)
- [服务器部署](docs/deployment.md)

提交信息请遵循 [Conventional Commits](https://www.conventionalcommits.org/)，如 `feat(site): refine liquid glass experience`。

## License

[GPL-3.0 license](LICENSE)
