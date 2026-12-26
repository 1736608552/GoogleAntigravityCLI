# 执行记录：独立部署路径隔离与 `cmd/main` 孤儿进程兜底（v1.37.5-4）

## 已完成代码修改
- `server/modules/providers/list/antigravity/antigravity-accounts.service.ts`
  - 新增 `getLegacyDataMirrorDir()`：仅在未设置 fnOS 独立包变量（`TRIM_APPDEST` / `TRIM_PKGHOME` / `TRIM_PKGVAR`）且 `resolveAntigravityHome()` 位于 `/vol1/@apphome/GoogleAntigravityCLI` 下时返回旧 `data/` 镜像目录。
  - 更新 `persistLsSession()`、`getLanguageServerSession()`、`getActiveEmail()`、`loadAccounts()`、`saveAccounts()`、`switchAccount()`：独立部署仅读写自身 `resolveAntigravityStateDir()`，不再跨实例向旧 `3100` 目录双写或串读。
- `server/modules/providers/list/antigravity/antigravity-proxy.ts`
  - 新增 `resolveProxyTogglePaths()`、`resolveUrnAuthPaths()`、`resolveUrnSocksBin()`、`resolveUrnSocksLog()`：优先使用 `TRIM_APPDEST` / `TRIM_PKGVAR` / `process.cwd()` 动态解析；`3200` 独立部署不再跨界读写旧 `3100` 路径或误用旧二进制。
  - 同步更新 `listRunningUrnSocksPidsAsync()`（含正则转义）、`readMatchedCountryFromLog()`、`rotateOversizedLogSyncIfSafe()`、`spawnUrnSocks()` 等所有引用点。
- `server/modules/providers/list/antigravity/antigravity-auth.provider.ts`
  - `resolveAntigravityBinary()` 改为优先 `AGY_BIN` -> 当前安装目录 `bin/` -> `AGY_HOME/.local/bin/`，旧 `3100` 路径仅在非独立部署下兜底。
- `server/modules/system/system.service.ts`
  - `findAntigravityCandidates()` 在独立 fnOS 部署下不再回退旧 `3100` 二进制路径。
- 回归测试：
  - `server/modules/providers/tests/antigravity-accounts-reset.test.ts`：新增 `getLegacyDataMirrorDir` 隔离用例。
  - `server/modules/providers/tests/antigravity-proxy.test.ts`：新增独立 fnOS 环境路径隔离用例，并给 `getProxyHealthStatusAsync` 传入 `preloadedCtrlStatus: null` 隔离宿主机真实控制面状态。
- `cmd/main`（打包至 `v4` `.fpk`）：
  - 新增 `matches_server_entry()`、`find_orphan_pids()`、`kill_pid_gracefully()`：在 `app.pid` 丢失时自动识别并回写 PID，`stop` 时兜底查杀残留孤儿进程（精准匹配 `node` + 完整 `${SERVER_ENTRY}`，不误伤 `3100`）。
  - `start` 导出 `TRIM_APPDEST`、`TRIM_PKGVAR`、`TRIM_PKGHOME` 环境变量给 Node 后端，并将启动存活检查延长至最多 5 秒（每 0.5 秒检查一次）。
- `manifest`（打包至 `v4` `.fpk`）：
  - 版本号由 `1.37.5-3` 叠加至 `1.37.5-4`，重新生成 `checksum`。

## 验证命令与真实输出
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/antigravity-accounts-reset.test.ts server/modules/providers/tests/antigravity-proxy.test.ts server/modules/system/tests/system.service.test.ts` -> **17/17 pass**（0 fail）
- `npx tsc --noEmit -p server/tsconfig.json` -> **exit 0**
- `npm run lint:server` -> **0 errors, 24 warnings**（无新增错误）
- `npm run build:server` -> **exit 0**（已更新并 promote `dist-server/`）
- `cmd/main` 孤儿进程烟测 -> `ORPHAN=4089790 RECOVERED=4089790` / `PASS: orphan detected, pid restored, and stopped cleanly`
- `fnpack build -d /tmp/agy_fpk_v4_build/fpk_src --nosign` -> **Packing successfully**（361M，`version = 1.37.5-4`，`checksum = 7565f2cfbb96a69b91556658c51c4673`）
- 交付文件 SHA256：`4907174ec5ae62d0f76d9a623d539c87d505baaa476a2d3c95a1f6f2c8a74b1c`
- 临时目录 `/tmp/agy_fpk_v4_build` 已删除。
