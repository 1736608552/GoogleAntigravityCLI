# URnetwork SOCKS5 代理修复与验证总结 (Finish Report)

## 1. 修复概览
针对 URnetwork SOCKS5 代理模块在 **UI 显示准确性**、**底层调度逻辑** 及 **运行稳定性** 上的关键问题完成全面修复，并同步重建前后端产物（`dist/` 与 `dist-server/`）。

### 1.1 底层代理调度与稳定性修复 (`server/modules/providers/list/antigravity/antigravity-proxy.ts`, `antigravity-runtime.provider.ts`, `provider.routes.ts`, `server/index.ts`)
- **修复 `waitForUrnLoginCompletion` 与真假健康态**：
  - 扩展 `ProxyHealthState['probeState']`（`'sleeping' | 'probing' | 'verified' | 'failed'`），删除 `lastCheckTime === 0` 即返回 `healthy: true` 的虚假绿灯。
  - 将按需 `waitSocksReady()` 与 `testProxyConnectivity('yes')` 的结果同步写回 `proxyHealthState`（仍严格保持 19999 专有通道零后台 10s Ping 轮询）。
  - 进程重启或进入休眠/直连模式时重置陈旧的健康状态与延迟记录。
- **修复 78MB `socks.log` 扫描阻塞与旧国家日志错位**：
  - 删除全量 `execFileAsync('grep', ['-a', 'country matched', lp])`，改为 `readMatchedCountryFromLog()` 读取本次启动偏移量或最近 256KB 滑动窗口；在无活跃进程写入且超 10MB 时自动轮转日志。
  - 非当前启动偏移时若历史国家与目标配置国家不一致，拒绝返回旧国家误导前端。
- **消除事件循环阻塞与并发竞态**：
  - 删除同步 `isSocksListening` / `getProxyHealthStatus` 中的 `execFileSync('ss', ...)` 阻塞调用，全链路改用 `isSocksListeningAsync` 与 `getProxyHealthStatusAsync`。
  - `startUrnSocksInstant` / `stopUrnSocksInstant` / `rotateNodeAndVerify` 增加并发互斥锁（`startInFlight` / `stopInFlight` / `rotateInFlight`）及 `proxyGeneration` 代数校验，防止 1.5s 延迟云端注销误杀刚新起的活跃客户端 `client_id`。
  - `spawnUrnSocks` 由 shell 字符串 `exec(...)` 改为 `spawn(..., { detached: true })` 数组传参，消除 shell 元字符解析/注入风险。
  - `resolveAntigravityProxyEnv` 冷启动拉起代理后共享等待同一 `readyWaiter`；`wakeProxyNow` 唤醒无活跃对话时正确启动空闲休眠倒计时；`rotateNodeAndVerify` 先发送 `SIGINT` 优雅退网并等待 `waitSocksReady` 再测速，避免慢节点在 250ms 内被误杀。
  - `antigravity-runtime.provider.ts` 移除两处裸 `exec('pkill ...')`，替换为受控 `rotateNodeAndVerify(3)` 与 `markProxyDegraded` + `stopUrnSocksInstant`。
  - `fetchUrnBalanceDetails` 按 `userAuth` 隔离缓存，保存账密时调用 `invalidateUrnBalanceCache()`。

### 1.2 前端 UI 显示准确性修复 (`AntigravityProxySection.tsx`, `AntigravityUrnBalanceCard.tsx`, `AntigravityAccountManager.tsx`)
- **修复登录轮询 12s 必超时 Bug**：`waitForUrnLoginCompletion` 原先错误判断 `result?.ok`（后端返回 `{ success, latencyMs }`），导致每次保存配置/开启代理均必然超时；已修正为 `result?.success || result?.ok`。
- **状态指示严格绑定后端真值**：监听、休眠倒计时、当前出口、`activeProviderCount`、链路健康均直接反映后端实时 `proxyStatus`；区分「已监听待验证」「链路实测通畅」「节点异常」「休眠挂起」「直连模式」，移除伪造的 `450ms` 假延迟和未测速即闪烁的红灯。
- **实时动态刷新与去冗余请求**：可见时每 4s 轮询纯只读 `/proxy/status` 并本地 1s 平滑递减休眠倒计时；拆除未在 JSX 渲染的 `accounts`/`quotaSnapshot` 死代码及无谓的 Google 上游配额穿透请求；删除 `AntigravityAccountManager.tsx` 死代码。
- **统一开关与立即生效**：顶部快捷按钮与下方主开关共享 `handleSwitchProxyMode` 实时持久化；保存配置传 `restartImmediately` 使更换国家立即生效并联动刷新 `AntigravityUrnBalanceCard`；支持非默认列表自定义国家的正确回显。

## 2. 自动化自检与验证结论
- **后端定向测试**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/antigravity-proxy.test.ts server/modules/providers/tests/antigravity-runtime.test.ts server/modules/providers/tests/provider.routes.test.ts` —— **15/15 全部通过**。
- **前端定向测试**：`npx vitest run src/modules/settings/tests/antigravityProxySection.test.tsx src/modules/settings/tests/settingsControllerCodeEditor.test.ts` —— **9/9 全部通过**。
- **类型与静态检查**：`npm run typecheck` 通过；修改的 9 个文件 `npx oxlint --quiet` 0 errors。
- **产物构建**：`npm run build` 成功生成最新 `dist/` 与 `dist-server/`。
