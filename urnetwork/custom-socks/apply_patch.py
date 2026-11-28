#!/usr/bin/env python3
"""将零额度软休眠、亚秒级热唤醒及精简出口窗口能力注入 urnetwork/proxy/socks。"""

import os
import shutil
import sys


def replace_exact(content: str, old: str, new: str, label: str) -> str:
    if old not in content:
        raise RuntimeError(f"Patch anchor not found: {label}")
    if content.count(old) != 1:
        raise RuntimeError(f"Patch anchor matched multiple times: {label}")
    return content.replace(old, new, 1)


def patch_main_go(socks_dir: str) -> None:
    path = os.path.join(socks_dir, "main.go")
    with open(path, "r", encoding="utf-8") as f:
        src = f.read()

    src = replace_exact(
        src,
        """\t\tmetricsEveryMs int64
\t\tresetMetrics   bool
\t\treliability    string
\t\tcontrol        string
\t}{}""",
        """\t\tmetricsEveryMs int64
\t\tresetMetrics   bool
\t\treliability    string
\t\tcontrol        string
\t\tmaxExits       int
\t\tstartSleeping  bool
\t}{}""",
        "cfg fields",
    )

    src = replace_exact(
        src,
        """    --reliability=<file>           json file of reliability settings applied at startup (env RELIABILITY)` + controlUsage + `""",
        """    --reliability=<file>           json file of reliability settings applied at startup (env RELIABILITY)
    --max-exits=<n>                limit concurrent exits to N (env MAX_EXITS, 0 = default)
    --start-sleeping               start listening without opening contracts until wake/connect (env START_SLEEPING=1)` + controlUsage + `""",
        "usage flags",
    )

    src = replace_exact(
        src,
        """\tcfg.reliability = pick("--reliability", "RELIABILITY", "")
\tcfg.control = controlFlag(pick)""",
        """\tcfg.reliability = pick("--reliability", "RELIABILITY", "")
\tcfg.control = controlFlag(pick)
\tif rawMaxExits := pick("--max-exits", "MAX_EXITS", ""); rawMaxExits != "" {
\t\tn, convErr := strconv.Atoi(rawMaxExits)
\t\tif convErr != nil || n < 0 || n > 16 {
\t\t\tfmt.Fprintln(os.Stderr, "--max-exits must be between 0 and 16")
\t\t\tos.Exit(1)
\t\t}
\t\tcfg.maxExits = n
\t}
\tstartSleepingOpt, _ := opts.Bool("--start-sleeping")
\tcfg.startSleeping = startSleepingOpt || os.Getenv("START_SLEEPING") == "1" """,
        "parse flags",
    )

    old_session_block = """\t\tclientJWT, err := authNetworkClient(
\t\t\tctx,
\t\t\tcfg.apiURL,
\t\t\tjwt,
\t\t\t&connect.AuthNetworkClientArgs{
\t\t\t\tDescription: "my device",
\t\t\t\tDeviceSpec:  "socks5",
\t\t\t},
\t\t)

\t\tif err != nil {
\t\t\treturn fmt.Errorf("auth network client failed: %w", err)
\t\t}

\t\tclientID, err := parseByJwtClientId(clientJWT)
\t\tif err != nil {
\t\t\treturn fmt.Errorf("parse byJwt client id failed: %w", err)
\t\t}

\t\tfmt.Println("my clientID:", clientID)

\t\tgenerator := connect.NewApiMultiClientGenerator(
\t\t\tctx,
\t\t\tprovidersSpec,
\t\t\tconnect.NewClientStrategyWithDefaults(ctx),
\t\t\t// exclude self
\t\t\t[]connect.Id{
\t\t\t\tclientID,
\t\t\t},
\t\t\tcfg.apiURL,
\t\t\tclientJWT,
\t\t\tcfg.platformURL,
\t\t\t"my device",
\t\t\t"socks5",
\t\t\t"0.0.0",
\t\t\t&clientID,
\t\t\t// connect.DefaultClientSettingsNoNetworkEvents,
\t\t\tconnect.DefaultClientSettings,
\t\t\tconnect.DefaultApiMultiClientGeneratorSettings(),
\t\t)

\t\tdev, err := connect.CreateTunWithDefaults(ctx)
\t\tif err != nil {
\t\t\treturn fmt.Errorf("create net tun failed: %w", err)
\t\t}

\t\tmc := connect.NewRemoteUserNatMultiClientWithDefaults(
\t\t\tctx,
\t\t\tgenerator,
\t\t\tfunc(source connect.TransferPath, provideMode protocol.ProvideMode, ipPath *connect.IpPath, packet []byte) {
\t\t\t\t_, err := dev.Write(packet)
\t\t\t\tif err != nil {
\t\t\t\t\tfmt.Println("packet write error:", err)
\t\t\t\t}
\t\t\t},
\t\t\tprotocol.ProvideMode_Network,
\t\t)

\t\tif cfg.reliability != "" {
\t\t\t// merge over the current (default) settings so unspecified fields
\t\t\t// keep their defaults instead of being zeroed
\t\t\tf, err := parseReliabilityFile(cfg.reliability)
\t\t\tif err != nil {
\t\t\t\treturn fmt.Errorf("reliability settings: %w", err)
\t\t\t}
\t\t\tsettings, err := mergeReliabilitySettings(mc.ReliabilitySettings(), *f)
\t\t\tif err != nil {
\t\t\t\treturn fmt.Errorf("reliability settings: %w", err)
\t\t\t}
\t\t\tmc.SetReliabilitySettings(settings)
\t\t\tfmt.Printf("reliability settings loaded from %s\\n", cfg.reliability)
\t\t}

\t\tif cfg.control != "" {
\t\t\tif err := startControl(ctx, stop, cfg.control, mc); err != nil {
\t\t\t\treturn err
\t\t\t}
\t\t}

\t\tif cfg.resetMetrics {
\t\t\tmc.ResetReliabilityMetrics()
\t\t\tfmt.Println("reliability metrics reset")
\t\t}

\t\tif cfg.metricsEveryMs > 0 {
\t\t\tgo func() {
\t\t\t\tticker := time.NewTicker(time.Duration(cfg.metricsEveryMs) * time.Millisecond)
\t\t\t\tdefer ticker.Stop()
\t\t\t\tfor {
\t\t\t\t\tselect {
\t\t\t\t\tcase <-ctx.Done():
\t\t\t\t\t\treturn
\t\t\t\t\tcase <-ticker.C:
\t\t\t\t\t\tprintReliabilityMetrics(mc)
\t\t\t\t\t}
\t\t\t\t}
\t\t\t}()
\t\t\tfmt.Printf("reliability metrics every %dms\\n", cfg.metricsEveryMs)
\t\t}

\t\tsource := connect.SourceId(clientID)

\t\tgo func() {
\t\t\tfor {
\t\t\t\tpacket, err := dev.Read()
\t\t\t\tif err == nil {
\t\t\t\t\tmc.SendPacket(
\t\t\t\t\t\tsource,
\t\t\t\t\t\tprotocol.ProvideMode_Network,
\t\t\t\t\t\tpacket,
\t\t\t\t\t\ttime.Second*15,
\t\t\t\t\t)
\t\t\t\t}
\t\t\t\tif err != nil {
\t\t\t\t\tfmt.Println("read error:", err)
\t\t\t\t\treturn
\t\t\t\t}
\t\t\t}
\t\t}()

\t\tsocksProxy := proxy.NewSocksProxyWithDefaults()
\t\tsocksProxy.ConnectDialWithRequest = func(ctx context.Context, r proxy.SocksRequest, network string, addr string) (net.Conn, error) {
\t\t\tfmt.Println("Dialing", network, addr, r.DestAddr.FQDN)
\t\t\treturn dev.DialContext(ctx, network, addr)
\t\t}"""

    new_session_block = """\t\tctrl := newStandbyController(
\t\t\tctx,
\t\t\tstandbyConfig{
\t\t\t\tapiURL:          cfg.apiURL,
\t\t\t\tplatformURL:     cfg.platformURL,
\t\t\t\tuserAuth:        cfg.userAuth,
\t\t\t\tpassword:        cfg.password,
\t\t\t\tauthCode:        cfg.authCode,
\t\t\t\tjwt:             jwt,
\t\t\t\tproviderID:      cfg.providerID,
\t\t\t\tcity:            cfg.city,
\t\t\t\tcountry:         cfg.country,
\t\t\t\tregion:          cfg.region,
\t\t\t\tmaxExits:        cfg.maxExits,
\t\t\t\treliabilityPath: cfg.reliability,
\t\t\t\tresetMetrics:    cfg.resetMetrics,
\t\t\t},
\t\t\tjwt,
\t\t\tprovidersSpec,
\t\t)
\t\tdefer func() {
\t\t\t_, _ = ctrl.Sleep()
\t\t}()

\t\tif !cfg.startSleeping {
\t\t\tif _, err := ctrl.Wake(ctx); err != nil {
\t\t\t\treturn err
\t\t\t}
\t\t} else {
\t\t\tfmt.Println("socks5 started in sleeping standby mode (0 active contracts)")
\t\t}

\t\tif cfg.control != "" {
\t\t\tif err := startControl(ctx, stop, cfg.control, ctrl); err != nil {
\t\t\t\treturn err
\t\t\t}
\t\t}

\t\tif cfg.metricsEveryMs > 0 {
\t\t\tgo func() {
\t\t\t\tticker := time.NewTicker(time.Duration(cfg.metricsEveryMs) * time.Millisecond)
\t\t\t\tdefer ticker.Stop()
\t\t\t\tfor {
\t\t\t\t\tselect {
\t\t\t\t\tcase <-ctx.Done():
\t\t\t\t\t\treturn
\t\t\t\t\tcase <-ticker.C:
\t\t\t\t\t\tprintReliabilityMetrics(ctrl)
\t\t\t\t\t}
\t\t\t\t}
\t\t\t}()
\t\t\tfmt.Printf("reliability metrics every %dms\\n", cfg.metricsEveryMs)
\t\t}

\t\tsocksProxy := proxy.NewSocksProxyWithDefaults()
\t\tsocksProxy.ConnectDialWithRequest = func(dialCtx context.Context, r proxy.SocksRequest, network string, addr string) (net.Conn, error) {
\t\t\tfmt.Println("Dialing", network, addr, r.DestAddr.FQDN)
\t\t\treturn ctrl.DialContext(dialCtx, network, addr)
\t\t}"""

    src = replace_exact(src, old_session_block, new_session_block, "session lifecycle")
    # 清理不再使用的 protocol import（如有）交由检查：protocol 不再在 main.go 直接使用
    src = src.replace('\t"github.com/urnetwork/connect/protocol"\n', '')

    with open(path, "w", encoding="utf-8") as f:
        f.write(src)


def patch_control_server(socks_dir: str) -> None:
    path = os.path.join(socks_dir, "control_server.go")
    with open(path, "r", encoding="utf-8") as f:
        src = f.read()

    src = replace_exact(
        src,
        """\tmux.HandleFunc("/exits", self.handleExits)
\tmux.HandleFunc("/stats", self.handleStats)""",
        """\tmux.HandleFunc("/exits", self.handleExits)
\tmux.HandleFunc("/stats", self.handleStats)
\tmux.HandleFunc("/status", self.handleStatus)""",
        "register /status route",
    )

    src = replace_exact(
        src,
        """\tcase "shuffle":
\t\tself.mc.Shuffle()
\t\twriteJson(w, http.StatusOK, map[string]any{"ok": true})""",
        """\tcase "sleep":
\t\tif lc, ok := self.mc.(standbyLifecycle); ok {
\t\t\tslept, err := lc.Sleep()
\t\t\tif err != nil {
\t\t\t\twriteJson(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
\t\t\t\treturn
\t\t\t}
\t\t\twriteJson(w, http.StatusOK, map[string]any{"ok": true, "sleeping": true, "changed": slept})
\t\t} else {
\t\t\twriteJson(w, http.StatusNotImplemented, map[string]string{"error": "standby lifecycle unsupported"})
\t\t}
\tcase "wake":
\t\tif lc, ok := self.mc.(standbyLifecycle); ok {
\t\t\twakeMs, err := lc.Wake(r.Context())
\t\t\tif err != nil {
\t\t\t\twriteJson(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
\t\t\t\treturn
\t\t\t}
\t\t\twriteJson(w, http.StatusOK, map[string]any{"ok": true, "sleeping": false, "wakeMs": wakeMs})
\t\t} else {
\t\t\twriteJson(w, http.StatusNotImplemented, map[string]string{"error": "standby lifecycle unsupported"})
\t\t}
\tcase "shuffle":
\t\tself.mc.Shuffle()
\t\twriteJson(w, http.StatusOK, map[string]any{"ok": true})""",
        "sleep/wake actions",
    )

    src = replace_exact(
        src,
        "// GET /stats -> session elapsed + traffic counters",
        """// GET /status -> standby lifecycle status (sleeping vs active)
func (self *controlServer) handleStatus(w http.ResponseWriter, r *http.Request) {
\tif lc, ok := self.mc.(standbyLifecycle); ok {
\t\twriteJson(w, http.StatusOK, lc.Status())
\t\treturn
\t}
\twriteJson(w, http.StatusOK, standbyStatus{Sleeping: false, Active: true})
}

// GET /stats -> session elapsed + traffic counters""",
        "handleStatus method",
    )

    with open(path, "w", encoding="utf-8") as f:
        f.write(src)


def main() -> None:
    if len(sys.argv) != 2:
        print("Usage: apply_patch.py <path-to-urnetwork-proxy-repo>", file=sys.stderr)
        sys.exit(2)

    proxy_repo = os.path.abspath(sys.argv[1])
    socks_dir = os.path.join(proxy_repo, "socks")
    custom_dir = os.path.dirname(os.path.abspath(__file__))

    if not os.path.isdir(socks_dir):
        print(f"socks directory not found: {socks_dir}", file=sys.stderr)
        sys.exit(1)

    for fname in ("standby_manager.go", "standby_test.go"):
        shutil.copy2(os.path.join(custom_dir, fname), os.path.join(socks_dir, fname))

    patch_main_go(socks_dir)
    patch_control_server(socks_dir)
    print("Successfully patched urnetwork/proxy/socks with standby lifecycle support.")


if __name__ == "__main__":
    main()
