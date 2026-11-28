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
