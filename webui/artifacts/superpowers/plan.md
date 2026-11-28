# URnetwork SOCKS5 代理逻辑、UI 准确性与稳定性修复计划

## 1. 目标与问题范围
彻底修复 URnetwork SOCKS5 代理模块存在的前后端逻辑断裂、状态机竞态与 UI 显示失真问题，严格遵守「19999 专有通道零主动后台 Ping / 零额外流量」约束。

## 2. 核心修改清单
### 后端 (`server/modules/providers/list/antigravity/antigravity-proxy.ts`, `antigravity-runtime.provider.ts`, `provider.routes.ts`, `server/index.ts`)
1. **消除事件循环阻塞**：将 `getProxyHealthStatus()`、`setProxyToggle()` 与延迟回收定时器中的同步 `execFileSync('ss', ...)` 替换为异步 `isSocksListeningAsync` / `getProxyHealthStatusAsync()`。
2. **修复 `socks.log` 78MB 全文件 `grep` 与旧日志污染**：
   - 使用安全非阻塞的尾部/起始偏移读取（`readMatchedCountryFromLog`），仅读取自本次启动偏移量（或末尾 256KB）解析 `country matched`，并在启动前无运行实例且日志超过 10MB 时做安全轮转截断。
   - 若解析出的国家与当前目标配置不符且无当次偏移句柄，不拿旧日志误导 UI。
3. **重塑真实可靠的 `proxyHealthState`**：
   - 移除 `lastCheckTime === 0` 时无条件 `healthy = true` 的虚假绿灯。
   - 增加 `probeState: 'sleeping' | 'probing' | 'verified' | 'failed'`。
   - 将 `waitSocksReady()`（仅在按需唤醒/预热时触发一次轻量握手）和 `testProxyConnectivity('yes')` 的结果同步写入 `proxyHealthState`。
   - 新进程启动或重启/休眠时清空上一个进程残留的健康状态。
4. **消除并发竞态与注入风险**：
   - `spawnUrnSocks` 从 `exec` shell 字符串拼接改为安全的 `spawn(URN_SOCKS_BIN, args, { detached: true, ... })`。
   - `startUrnSocksInstant` / `stopUrnSocksInstant` / `rotateNodeAndVerify` 增加并发互斥锁（`startInFlight` / `rotateInFlight`）与单调递增 `proxyGeneration`，防止延迟 1.5s 云端清理误杀刚唤醒的新客户端 `clientID`。
   - `resolveAntigravityProxyEnv` 冷启动拉起代理后同步等待 `waitSocksReady()`（复用同一 `readyWaiter`），避免 CLI 首包卡死。
   - `wakeProxyNow` 唤醒后若无活跃对话正确置为 `'idle'` 并启动自动休眠计时，不再永久卡在 `'active'`。
   - `rotateNodeAndVerify` 先发送 `SIGINT` 给旧进程优雅退网再兜底 `SIGKILL`，启动后等待 `waitSocksReady` 再测速，避免高 RTT 节点在 250ms 内被假失败误杀。
   - `fetchUrnBalanceDetails` 缓存按 `userAuth` 校验并支持保存配置后主动失效。
5. **Runtime 集成修复 (`antigravity-runtime.provider.ts`)**：
   - 替换 403 WAF 处的裸 `pkill` 为 `await rotateNodeAndVerify(3)`；替换看门狗超时处的裸 `pkill` 为安全的降级标记与受控 `stopUrnSocksInstant`。

### 前端 (`AntigravityProxySection.tsx`, `AntigravityUrnBalanceCard.tsx`, `AntigravityAccountManager.tsx`)
1. UI 运行态横幅（模式/监听/休眠/倒计时/出口国家/健康状态）严格绑定后端实时 `proxyStatus`，绝不使用未保存的表单草稿覆盖真实运行态。
2. 统一主开关与顶部快捷模式的切换行为（点击立即持久化生效），消除双开关割裂。
3. 在设置页挂载可见时，每 4 秒轻量轮询只读本地 `/proxy/status` 并搭配本地 1 秒平滑递减 `idleSecondsRemaining`（零外网流量）。
4. 分离 `loadProxyStatusOnly` 与 `loadAllSettings`，操作代理不再重复向 Google 拉取配额。
5. 修复四态链路健康展示，去除伪造的 `latency || 450` 假延迟和无故闪烁的红灯。
6. 保存账密后通过 `balanceRefreshKey` 触发 `AntigravityUrnBalanceCard` 刷新；清理 `AntigravityAccountManager.tsx` 未使用的死代码。

## 3. 验证策略
- 后端单元测试 (`server/modules/providers/tests/antigravity-proxy.test.ts`)
- 前端组件逻辑与渲染测试 (`src/modules/settings/tests/antigravityProxySection.test.ts`)
- 全量校验：`npm run test`, `npm run test:client`, `npm run typecheck`, `npm run lint`, `npm run build`
