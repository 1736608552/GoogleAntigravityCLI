# 最终交付报告：彻底修复页面刷新/服务重连/token 轮换导致的误退登问题

## 1. 根因与修复要点
1. **修复 `AuthContext` 中 `finally` 导致网络/重启期闪现登录页的缺陷**：
   - 原 `dbc8fd1` 在 `catch` 中 `return` 仍会执行 `finally { setIsLoading(false); }`，导致断网或服务重启时立刻渲染 `<LoginForm />`。
   - 现改为使用 `keepLoadingForRetry` 显式控制 `finally` 是否结束加载状态；同时将 `api.auth.status()` 非 2xx（如 502/503）、非 JSON 响应以及 `api.auth.user()` 5xx/非 JSON 响应统一纳入带 token 保活重试（3s），确保在服务重启或网关抖动期间停留在加载页并自动恢复会话。
2. **消除 `checkAuthStatus` 对 `token` 与 `t` 的依赖导致的整树重挂载**：
   - `checkAuthStatus` 改用 `getStoredAuthToken()` 与 `tRef.current`，不再因 `login()`、语言包加载或服务端 `X-Refreshed-Token` 轮换 token 而重触发校验并卸载 `<ProtectedRoute>`。
3. **门控外层 Provider 挂载期受保护接口请求**：
   - `PluginsProvider` 与 `TasksSettingsProvider` 现通过 `useAuth()` 与 `IS_PLATFORM` 门控，仅在认证完成且已登录时发起 `/api/plugins` 与 `/api/taskmaster/installation-status` 请求，登录后自动拉取、登出时清理状态，消除未登录态 `401 + X-Auth-Error` 报错与登录竞态。
4. **收紧 `X-Auth-Error` 会话失效判定**：
   - 在 `src/shared/authToken.ts` 新增共享函数 `shouldExpireAuthSession(sentToken, isPlatform)`，并在 `authenticatedFetch` 与 `useFileTreeUpload` 复用：未携带 token 的请求或发出后已被新 token 覆盖的陈旧请求收到 `X-Auth-Error` 时不再误清除当前会话。

## 2. 分级代码审查结论（Blocker / Major / Minor / Nit）
- **Blocker / Major / Minor**：0 项。
- **Nit**：无；遵循 `frontend-module-standards`（`@/` 路径别名、跨模块经 `index.ts` 导入、`type` 优先、无重复逻辑）。

## 3. 验证与构建状态
- `npx vitest run src/shared/tests/authToken.test.ts src/shared/tests/authenticatedFetch.test.ts src/modules/auth/tests/authContextPersistence.test.tsx`：**3/3 文件、29/29 用例通过**。
- `npm run typecheck`：**通过（0 errors）**。
- `npx oxlint --quiet`（改动 8 个文件）：**0 errors**（8 warnings）。
- `npm run test:client`：60/63 文件、413/423 用例通过（仅 3 个仓库既有默认 provider/文案测试失败，与本次改动无关）。
- `npm run build:client`：成功更新 `webui/dist/`，本地 3100 服务已直接提供新构建产物 `dist/assets/index-CTgh3wW2.js`。
