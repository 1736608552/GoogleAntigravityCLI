# 交付总结：独立部署路径隔离与 `cmd/main` 孤儿进程兜底（v1.37.5-4）

## 交付产物
- **新版安装包**：`/vol1/@apphome/GoogleAntigravityCLI/public/google-antigravity-cli-1.37.5-v4-x86.fpk`
  - 版本：`1.37.5-4`（可直接在飞牛应用中心平滑覆盖升级，无需卸载，数据全保留）
  - 大小：`361M`
  - MD5 (`manifest checksum`)：`7565f2cfbb96a69b91556658c51c4673`
  - SHA256：`4907174ec5ae62d0f76d9a623d539c87d505baaa476a2d3c95a1f6f2c8a74b1c`
- **后端源码与构建产物**：已同步更新 `server/` 与 `dist-server/`。

## 代码审查分级结果
- **Blocker**: 0
- **Major**: 0
- **Minor**: 0（原 `antigravity-proxy.test.ts` 对宿主机 `19998` 控制面的隐式依赖已在本次一并修复为 `preloadedCtrlStatus: null`）
- **Nit**: `antigravity-auth.provider.ts` 等未改动区域存在仓库既有 `importx(order)` warning（24 条，0 error），不在本次改动范围内未做无关重构。

## 待用户执行的安装步骤
- **方式一（推荐）**：飞牛应用中心 → 手动安装 → 选择 `google-antigravity-cli-1.37.5-v4-x86.fpk` 直接升级。
- **方式二（root SSH）**：先 `sudo -i` 切到 `root`，执行：
  `appcenter-cli install-fpk /vol1/@apphome/GoogleAntigravityCLI/public/google-antigravity-cli-1.37.5-v4-x86.fpk`

## 环境与收尾状态
- `/tmp/agy_fpk_v4_build` 与临时测试目录均已彻底清理，无残留临时进程或端口监听。
- 未自动重启线上 `3100` 服务，也未擅自执行 `git commit`。
