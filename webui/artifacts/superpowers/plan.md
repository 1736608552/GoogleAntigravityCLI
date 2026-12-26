# 修复计划：独立部署路径隔离与 `cmd/main` 孤儿进程兜底（v1.37.5-4）

## 背景与目标
1. **跨实例硬编码路径导致 `EACCES` 报错与串号风险**：
   - `server/modules/providers/list/antigravity/antigravity-accounts.service.ts`、`antigravity-proxy.ts` 与 `antigravity-auth.provider.ts` 硬编码了旧 `3100` 实例路径 `/vol1/@apphome/GoogleAntigravityCLI/...`。
   - 独立安装的 fnOS `3200` 包（`/vol1/@appcenter/google-antigravity-cli`）运行时因此向旧目录双写 `accounts.json` 触发 `EACCES` 日志刷屏，且存在误读旧实例 `ls_session.json` / `active_account.json` / `urn-auth.env` / `urnetwork-socks` 的隐患。
2. **`cmd/main` 仅依赖 `app.pid` 导致孤儿进程无法识别与停止**：
   - 当 `app.pid` 丢失时，`is_running()` 误判未运行、`stop` 无法清理旧实例，导致反复 `EADDRINUSE` 启动失败。
3. **版本升级**：
   - 叠加 `manifest` 版本号 `1.37.5-3` -> `1.37.5-4`，确保飞牛应用中心可直接平滑升级覆盖安装并保留本地数据。

## 实施步骤
1. 修改 `antigravity-accounts.service.ts`：引入路径归属判定，仅当当前实例即旧 `3100` 部署根目录时才读写旧共享 `data/` 目录；独立部署仅读写自身 `resolveAntigravityStateDir()`。
2. 修改 `antigravity-proxy.ts`：将 `PROXY_TOGGLE_PATHS`、`URN_AUTH_PATHS`、`URN_SOCKS_BIN`、`URN_SOCKS_LOG` 改为按当前实例 `process.cwd()` / `TRIM_APPDEST` / `TRIM_PKGVAR` 动态解析；旧 `3100` 路径仅在对应旧部署本身运行时启用读写。
3. 修改 `antigravity-auth.provider.ts`：`resolveAntigravityBinary()` 优先 `AGY_BIN` 与当前安装目录 `../bin/`，旧 `3100` 路径降级为非独立部署的最后兜底。
4. 新增单元测试覆盖独立部署路径隔离（验证不会跨实例写旧目录、不会串读旧目录）。
5. 运行目标单元测试、`npm run build:server`、`npm run typecheck`、`npm run lint:server`。
6. 基于现有已安装应用包资源构建临时打包目录 `/tmp/agy_fpk_v4_build`，更新 `cmd/main`（按 `${SERVER_ENTRY}` 兜底识别/回写 PID/查杀孤儿进程）、更新 `manifest` 至 `1.37.5-4`（重算 `checksum`）、同步最新 `dist-server/`，打成 `.fpk` 并验证压缩包结构与 `bash -n`，最后清理 `/tmp` 临时目录。

## 验收标准
- `3100` 旧实例行为 100% 兼容不变。
- `3200` 独立实例在 `AGY_HOME`/`TRIM_PKGHOME`/`TRIM_PKGVAR` 独立设置时不再尝试读写 `/vol1/@apphome/GoogleAntigravityCLI/...`。
- `cmd/main` 在模拟 `app.pid` 缺失时能正确识别、停止并拉起对应 `${SERVER_ENTRY}` 进程，且不误伤其他路径实例。
- 新生成的 `google-antigravity-cli-1.37.5-v4-x86.fpk` 完整有效，`manifest` 为 `1.37.5-4`。
