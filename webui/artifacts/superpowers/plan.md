# 修复计划：彻底解决刷新/重连/token刷新导致的误退登与重登问题

## 1. 根因分析
通过排查代码与运行日志，确认存在以下 4 个相互作用的缺陷导致用户刷新后或正常使用中回到登录页：

1. **`AuthContext.tsx` `finally` 逻辑缺陷（来自 `dbc8fd1`）**：
   - `checkAuthStatus` 在 `catch` 分支中使用 `return` 试图跳过 `finally { setIsLoading(false); }`，但在 JS 中 `return` 仍会执行 `finally`。导致网络失败时 `isLoading` 立即变为 `false` 且 `user === null`，`ProtectedRoute` 直接闪出 `<LoginForm />`。
   - `api.auth.status()` 未检查 `response.ok` 与 JSON 有效性，`502/503` 等代理/重启瞬态错误会直接落入失败流程；`api.auth.user()` 遇到 `5xx` 也未保持加载状态重试。
2. **`checkAuthStatus` 依赖 `token` 导致整树重挂载与冗余校验**：
   - `token` 在 `checkAuthStatus` 的 `useCallback` 依赖数组中，每次登录成功或后端通过 `X-Refreshed-Token` 轮换 token，都会触发 `checkAuthStatus` 重新执行并将 `isLoading` 置为 `true`，导致 `<ProtectedRoute>` 短暂卸载整个工作区并重刷认证接口。
3. **`PluginsProvider` 与 `TasksSettingsProvider` 未门控鉴权状态**：
   - 两者在 `App.tsx` 中挂载于 `<ProtectedRoute>` 外层，却在首次挂载时无条件调用受保护接口 `api.plugins.list()` 与 `api.taskmaster.installationStatus()`。
   - 未登录时触发服务端 `401 + X-Auth-Error: invalid-token`，污染登录页错误提示；若用户在延迟请求返回前完成登录，还会发生竞态误清除新 token；且登录后不会自动重拉插件与 TaskMaster 状态。
4. **`authenticatedFetch` / `useFileTreeUpload` 未校验 `X-Auth-Error` 对应 token 时效性**：
   - 未携带 token 发出的请求，或请求发出后本地已更换/刷新为新 token 的陈旧请求，收到 `X-Auth-Error` 时仍无条件触发 `expireAuthSession()`。

## 2. 实施步骤
1. **编写回归测试（TDD）**：
   - 在 `src/shared/tests/authenticatedFetch.test.ts` 补充未携带 token 与陈旧 token 收到 `X-Auth-Error` 不得清除当前会话的用例。
   - 新增 `src/modules/auth/tests/authContextPersistence.test.tsx`，覆盖：网络异常/502 重试期间保持加载态并自动恢复会话、401 清除会话、`X-Refreshed-Token` 不卸载受保护内容、`PluginsProvider`/`TasksSettingsProvider` 鉴权门控。
2. **修复 `src/shared/authToken.ts`、`src/shared/api.ts` 与 `src/modules/file-tree/hooks/useFileTreeUpload.ts`**：
   - 抽取共享判断 helper `shouldExpireAuthSession(sentToken, isPlatform)`，确保仅当平台模式或发送时的 token 与当前存储 token 一致时才触发 `expireAuthSession()`。
3. **修复 `src/modules/auth/context/AuthContext.tsx`**：
   - `checkAuthStatus` 改为从 `getStoredAuthToken()` 读取最新 token，移除 `token` 状态依赖。
   - 使用 `keepLoadingForRetry` 标志控制 `finally` 中的 `setIsLoading(false)`，并对 `status`/`user` 的网络异常、5xx 与非法 JSON 响应在有 token 时统一保持加载态并在 3 秒后重试；在挂载期通过 `isMountedRef` 防止卸载后状态更新。
4. **门控 `src/modules/plugins/context/PluginsContext.tsx` 与 `src/modules/task-master/context/TasksSettingsContext.tsx`**：
   - 接入 `useAuth()` 与 `IS_PLATFORM`，仅在 `!isAuthLoading && user && (IS_PLATFORM || token)` 时发起受保护请求，登出时重置状态。
5. **全量验证与重建**：
   - 执行定向测试、`npm run test:client`、`npm run typecheck`、`npm run lint:client`、`npm run build:client`。
   - 检查运行服务进程树并安全更新构建产物与工件报告（`execution.md`、`finish.md`）。
