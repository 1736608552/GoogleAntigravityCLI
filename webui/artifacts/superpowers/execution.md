# URnetwork SOCKS5 代理修复执行日志

## 已完成修改
1. **`server/modules/providers/list/antigravity/antigravity-proxy.ts`**
   - 彻底移除事件循环阻塞的 `execFileSync('ss', ...)` 与 `getProxyHealthStatus()`，改为全异步 `isSocksListeningAsync` 与 `getProxyHealthStatusAsync`。
   - 用偏移量 + 256KB 尾部滑动窗口（`readMatchedCountryFromLog` / `parseMatchedCountryFromText`）替换对 78MB `socks.log` 的全文件 `grep`，并在无活跃进程启动前对超 10MB 日志执行安全轮转。
   - 重塑 `ProxyHealthState`（新增 `probeState: 'sleeping' | 'probing' | 'verified' | 'failed'`），删除 `lastCheckTime === 0` 伪造 `healthy = true`，将 `waitSocksReady()` 与 `testProxyConnectivity('yes')` 实测结果同步写回，进程启停/休眠实时重置状态。
   - 用数组参数的 `spawn(..., { detached: true })` 替代 shell 拼接 `exec`，并增加 `startInFlight` / `stopInFlight` / `rotateInFlight` 与 `proxyGeneration` 生命周期防误杀保护。
   - `resolveAntigravityProxyEnv` 冷启动后等待同一 `readyWaiter`；`wakeProxyNow` 唤醒无活跃会话时开启空闲休眠计时；`rotateNodeAndVerify` 先 `SIGINT` 退网、等待首个合约就绪后再测速；`fetchUrnBalanceDetails` 按 `userAuth` 隔离缓存并提供 `invalidateUrnBalanceCache`。
2. **`server/modules/providers/list/antigravity/antigravity-runtime.provider.ts`**
   - 移除 1589 和 1994 行裸 `pkill`，分别替换为 `markProxyDegraded` + 安全 `stopUrnSocksInstant` 以及 `await rotateNodeAndVerify(3)`。
3. **`server/modules/providers/provider.routes.ts` & `server/index.ts`**
   - 切换为异步 `getProxyHealthStatusAsync` / `isSocksListeningAsync`，保存凭据时调用 `invalidateUrnBalanceCache()`。
4. **`src/modules/settings/tabs/agents-settings/sections/content/AntigravityProxySection.tsx` & `AntigravityUrnBalanceCard.tsx` & `AntigravityAccountManager.tsx`**
   - 修正 `waitForUrnLoginCompletion` 误判 `result?.ok`（后端实际返回 `result?.success`）导致的 12s 假超时。
   - 状态指示灯/休眠/出口/健康严格绑定后端实时 `proxyStatus`；去除伪造的 `450ms` 假延迟；主开关与顶部快捷开关共用 `handleSwitchProxyMode` 实时持久化。
   - 新增可见时 4s 纯本地 `/proxy/status` 轮询 + 1s 本地倒计时平滑递减；拆分 `loadProxyStatusOnly`，操作代理不再重刷 Google 配额与渲染死代码。
   - 修复自定义国家列表回显；保存配置传 `restartImmediately`；账密保存后刷新 `AntigravityUrnBalanceCard`。

## 验证执行
正在运行前后端单元测试、类型检查与 `npm run build`...
