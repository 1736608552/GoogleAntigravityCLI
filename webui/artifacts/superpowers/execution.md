# URnetwork SOCKS5 代理优化与定制化执行记录

## 阶段一（77d5404）：代理状态机、并发竞态与 UI 显示准确性修复
- 完成 `antigravity-proxy.ts` 去阻塞全异步化、日志增量窗口解析、真实四态 `ProbeState` 与并发锁。
- 修复 `AntigravityProxySection.tsx` 假超时（`result.success`）、假延迟与状态指示失真。

## 阶段二：定制 `urnetwork-socks`（GitHub Actions 云端编译）与软休眠控制面接入
1. 在 `urnetwork/custom-socks/` 编写 Go 扩展：
   - `standby_manager.go`：`--max-exits=<n>`（收缩并发出口池至 2 路）、`--start-sleeping`、`--jwt` 跳过登录、`sleep`/`wake`/`DialContext` 无感热唤醒（休眠态通过 `mc.Close()` + `/network/remove-client` 彻底清零活跃合约与托管金，保留 JWT/选点热缓存与本地端口监听）。
   - `standby_test.go`：验证窗口收缩与休眠期全接口防空指针。
   - `apply_patch.py` & `.github/workflows/build-urnetwork-socks.yml`：于 GitHub Actions（Run `46201712267`）编译通过 `go test -tags dev -v ./...` 并发布 `urnetwork-socks-latest` Release。
2. 部署本地二进制 `/vol1/@apphome/GoogleAntigravityCLI/urnetwork/urnetwork-socks`（SHA256 `7729ebe1...`，已备份原版至 `urnetwork-socks.orig`）。
3. 升级 WebUI 服务端与前端：
   - `antigravity-proxy.ts`：启动注入 `--max-exits=2 --control=127.0.0.1:19998 --reliability=/tmp/urn-reliability.json` 及缓存 `JWT`；休眠/唤醒优先走控制面 `/actions` 零额度热待命；换 IP 优先控制面 `shuffle`；`startUrnSocksInstant` 互斥等待 `rotateInFlight`；新增 `ensureIdleTimerOnBoot()` 在服务重启接管运行态代理时自动倒计时休眠。
   - `antigravity-runtime.provider.ts`：`notifyTurnStarted(false)` 与前置准备并行启动。
   - `AntigravityProxySection.tsx`：完善热休眠待命状态的准确展示与文案同步。

## 阶段三（3ad5402 + 本次 WebUI 闭环）：5 处深度设计缺陷彻底收敛
1. **Go 端单用户精简出口池（`3ad5402`）**：
   - `urnetwork/custom-socks/standby_manager.go`：`maxExits <= 2` 时同步清零 `WindowTypeSpeed` 和 `LimitedWindowSizeFraction / LimitedWindowSizeMax`，消除额外 `Speed + Limited` 出口窗口。
   - GitHub Actions（Run `46203870903`）通过 `go test -tags dev -v ./...` 并完成静态构建；本地已校检 SHA256 并原子替换 `/vol1/@apphome/GoogleAntigravityCLI/urnetwork/urnetwork-socks`。
2. **修复旁路自唤醒空挂不休眠**：
   - `antigravity-proxy.ts`：`resolveAntigravityProxyEnv()` 支持在控制面休眠时经由 `startUrnSocksInstant()` 热唤醒，并协同 `getProxyStatus()` 在 `activeTurnsCount === 0 && !idleTimer && !prewarmTimer` 时兜底挂载 `armIdleSleepTimer()`。
3. **收紧输入框预热条件与窗口**：
   - `useProxyPrewarm.ts`：移除 `visibilitychange` 监听器与 `onFocus` 唤醒逻辑，`onKeyDown` 仅对可打印单字符或 IME `Process` 触发；新增单元测试 `src/modules/chat/tests/useProxyPrewarm.test.tsx`。
   - `antigravity-proxy.ts`：`PREWARM_HOLD_MS` 由 `90_000` 收缩至 `45_000`，仅当 `remaining > 0 && remaining < 15_000` 时由预热窗口接管倒计时，避免逆向拉长休眠。
4. **落地 `stable` 参数并清理 UI 假开关与盲目测速**：
   - `antigravity-proxy.ts`：`ensureReliabilityConfigFile(urn.stable)` 将 `stable` 映射至 `/tmp/urn-reliability.json` 的 `affinityStickyPastCap` 与 `tcpSequenceIdleTimeoutMs: 1800000`。
   - `AntigravityProxySection.tsx`：合并重复的顶部网络模式卡片与主开关卡片；将虚设 `privacy` / `quantum` 开关改为只读协议保障声明；用 `savedConfigRef` 比对真实配置变更以决定 `restartImmediately`；将 `waitForUrnLoginCompletion` 从 8 次 `curl` 竞抢优化为先判端口后最多 3 次有序验证；补充 `antigravityProxySection.test.tsx` 回归断言。
5. **修复 `FAILED_PRECONDITION (code 400)` 地区风控漏轮换问题**：
   - `antigravity-chinese-filter.ts`：抽出并导出共享判断函数 `isGoogleLocationOrBlockError()`。
   - `antigravity-runtime.provider.ts`：第 1993 行复用 `isGoogleLocationOrBlockError(errMsg)`，使 `FAILED_PRECONDITION / User location is not supported` 与 `403` 一样触发 `rotateNodeAndVerify(3)` 自动换 IP 重试，并仅在已有文本输出时改为 `'继续'`。
   - `antigravity-runtime.test.ts`：新增单测验证 `FAILED_PRECONDITION`、403 与中文拦截文案保持对齐。
