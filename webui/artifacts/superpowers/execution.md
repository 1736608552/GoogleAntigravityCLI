# 执行记录：修复刷新、重连与 token 轮换导致的认证退登问题

## 1. 实施步骤记录
1. **复核上下文与根因定位**：
   - 检查 `git log` 与上一会话记录，确认 `dbc8fd1` 在 `AuthContext.tsx` 的 `catch` 分支使用 `return` 企图跳过 `finally { setIsLoading(false); }`，实际 JS 仍会执行 `finally`，导致断网/重启恢复期立即渲染登录页。
   - 排查 `AuthContext.tsx` 依赖项，发现 `checkAuthStatus` 依赖 `token` 与 `t`，导致登录成功、语言切换或 `X-Refreshed-Token` 轮换 token 时重复执行 `checkAuthStatus()` 并闪烁卸载 `<ProtectedRoute>`。
   - 排查 `App.tsx` Provider 树，发现 `PluginsProvider` 与 `TasksSettingsProvider` 挂载于 `<ProtectedRoute>` 外层却在挂载时直接请求受保护接口（`/api/plugins`、`/api/taskmaster/installation-status`），未登录时触发 `401 + X-Auth-Error` 并与登录存在竞态。
   - 排查 `authenticatedFetch` 与 `useFileTreeUpload.ts`，补充 `X-Auth-Error` 对发送时 token 与当前存储 token 一致性的校验。
2. **TDD 回归测试编写与基线复现**：
   - 更新 `src/shared/tests/authenticatedFetch.test.ts`，新增未携带 token 与陈旧请求收到 `X-Auth-Error` 不得清除当前会话的 2 条用例，基线运行按预期失败（2 failed）。
   - 新增 `src/modules/auth/tests/authContextPersistence.test.tsx`，覆盖网络异常重连、502 代理错误重连、401 退登、`AUTH_TOKEN_REFRESHED_EVENT` 不重挂载工作区以及 `PluginsProvider`/`TasksSettingsProvider` 鉴权门控。
3. **代码实现**：
   - 修改 `src/shared/authToken.ts`：新增 `shouldExpireAuthSession(sentToken, isPlatform)`。
   - 修改 `src/shared/api.ts` 与 `src/modules/file-tree/hooks/useFileTreeUpload.ts`：复用 `shouldExpireAuthSession` 守卫。
   - 修改 `src/modules/auth/context/AuthContext.tsx`：引入 `keepLoadingForRetry` 显式控制 `finally`、补充 `status`/`user` 非 2xx 与非 JSON 响应容错重试、改用 `getStoredAuthToken()` 与 `tRef` 解耦 `checkAuthStatus` 依赖并加入 `isMountedRef` 保护。
   - 修改 `src/modules/plugins/context/PluginsContext.tsx` 与 `src/modules/task-master/context/TasksSettingsContext.tsx`：接入 `useAuth()` 门控并在未登录/登出时清理状态。

## 2. 验证命令与真实输出摘要
- 定向单元测试：`npx vitest run src/shared/tests/authToken.test.ts src/shared/tests/authenticatedFetch.test.ts src/modules/auth/tests/authContextPersistence.test.tsx` -> **3/3 文件、29/29 用例通过**（`authToken.test.ts` 12/12、`authenticatedFetch.test.ts` 12/12、`authContextPersistence.test.tsx` 5/5）。
- 类型与静态检查：`npm run typecheck` 通过（0 errors）；改动 8 个文件 `npx oxlint --quiet ...` **0 errors**（8 warnings）。
- 全量前端测试：`npm run test:client` -> 60/63 文件、413/423 用例通过；仅 3 个既有 fork 定制默认文案/默认 provider 测试（`selectedProvider.test.ts`、`selectedProviderSync.test.tsx`、`transcriptExport.test.tsx`）因仓库默认 `'antigravity'` / `'Antigravity cli'` 而失败，与本次改动无关。
- 构建与线上验证：`npm run build:client` 成功生成 `dist/index.html` 与 `dist/assets/index-CTgh3wW2.js`；`curl -s http://127.0.0.1:3100/ | grep "index-"` 确认线上 3100 端口已实时提供新版 `index-CTgh3wW2.js`。
