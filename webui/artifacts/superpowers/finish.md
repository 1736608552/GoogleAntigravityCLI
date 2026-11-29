# 最终交付报告：定制版 URnetwork SOCKS5（低占用 + 热休眠）与 WebUI 全链路接入

## 1. 交付架构与收益
- **云端编译产线**：已在仓库添加 `.github/workflows/build-urnetwork-socks.yml` 与 `urnetwork/custom-socks/`，通过 GitHub Actions 云端 `Go 1.27.4` 自动测试并产出静态可执行文件 `urnetwork-socks-linux-amd64`（已部署至 `/vol1/@apphome/GoogleAntigravityCLI/urnetwork/urnetwork-socks`，原版已保留为 `urnetwork-socks.orig`）。
- **低占用与零额度休眠**：
  - 激活状态通过 `--max-exits=2` 与精简 `--reliability`（关闭 `standingReserve`、`busyProbe`、`providerProbe`、空闲心跳），将并发出口由 `6+2` 路收敛到最多 2 路，托管锁定（`openTransferBytes`）与后台探活消耗大幅降低。
  - 空闲休眠通过本地控制面 `127.0.0.1:19998` 触发 `sleep`：立即关闭合约并向平台注销当前设备释放托管金（**0 活跃合约、0 探活、0 流量**），同时热缓存 `jwt` 与地区 `providersSpec` 并保持 `127.0.0.1:19999` 端口在线。
- **亚秒级热唤醒与并行启动**：
  - 对话唤醒、`prewarmProxy` 或新流量直连 `127.0.0.1:19999` 时触发 `wake`，跳过密码登录和节点查找直接建链；同时 WebUI `spawnAntigravity` 将代理唤醒与 CLI 本地参数初始化并行执行。
- **其他稳定性与交互设计闭环**：
  - 修复 `rotateNodeAndVerify` 与 `startUrnSocksInstant` 并发起双进程多设备的问题，换 IP 优先走控制面原地 `shuffle`。
  - 服务启动通过 `ensureIdleTimerOnBoot()` 对重启接管的运行中代理自动启动休眠倒计时；`resolveAntigravityProxyEnv()` 与 `getProxyStatus()` 对绕过 `notifyTurnStarted` 的唤醒同样挂载空闲休眠时钟。
  - Go 端 `maxExits <= 2` 彻底清零 `Speed`/`Limited` 额外出口窗口（Actions Run `46203870903` 编译上线）；`PREWARM_HOLD_MS` 收敛至 `45s` 并消除 `focus` / `visibilitychange` / 回车退格误预热及逆向延长休眠问题。
  - UI 移除无效 `privacy`/`quantum` 假开关改为只读协议声明，将 `stable` 真正落盘至 `/tmp/urn-reliability.json`（`affinityStickyPastCap` + `tcpSequenceIdleTimeoutMs: 1800000`），合并重复的开关卡片，并按配置 diff 精准决定保存后是否重启与有序建连检查。
  - 修复运行时遇到 Google `FAILED_PRECONDITION (code 400): User location is not supported` 时未触发 `rotateNodeAndVerify()` 的漏洞，与中文错误过滤器统一复用 `isGoogleLocationOrBlockError()` 实现自动换 IP 与原指令重发。

## 2. 验证清单（全部实测通过）
- Go 扩展单测（GitHub Actions Run `46203870903`，commit `3ad5402`）：`go test -tags dev -v ./...` 全部通过，本地 SHA256 校验通过并已部署。
- Node 后端单测：`antigravity-proxy.test.ts`、`antigravity-runtime.test.ts`、`provider.routes.test.ts` **16/16 通过 (0 fail)**。
- 前端 Vitest 单测：`antigravityProxySection.test.tsx`、`settingsControllerCodeEditor.test.ts`、`useProxyPrewarm.test.tsx` **3/3 文件、13/13 用例通过**。
- `npm run typecheck` 通过；改动文件 `npx oxlint --quiet` **0 errors**（83 warnings）。
- `npm run build` 成功生成并更新 `dist/` 与 `dist-server/`。
