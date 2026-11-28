package main

import (
	"context"
	"fmt"
	"net"
	"sync"
	"time"

	"github.com/urnetwork/connect"
	"github.com/urnetwork/connect/protocol"
)

type tunDevice interface {
	Read() ([]byte, error)
	Write(packet []byte) (int, error)
	DialContext(ctx context.Context, network string, addr string) (net.Conn, error)
}

type standbyStatus struct {
	Sleeping      bool   `json:"sleeping"`
	Active        bool   `json:"active"`
	MaxExits      int    `json:"maxExits"`
	ClientId      string `json:"clientId"`
	Country       string `json:"country"`
	LastWakeMs    int64  `json:"lastWakeMs"`
	LastSleepUnix int64  `json:"lastSleepUnix"`
}

type standbyLifecycle interface {
	Sleep() (bool, error)
	Wake(ctx context.Context) (int64, error)
	Status() standbyStatus
}

type standbyConfig struct {
	apiURL          string
	platformURL     string
	userAuth        string
	password        string
	authCode        string
	jwt             string
	providerID      string
	city            string
	country         string
	region          string
	maxExits        int
	reliabilityPath string
	resetMetrics    bool
}

// standbyController 负责托管 MultiClient 生命周期并实现 mcControl 接口，
// 在软休眠状态释放全部 Transfer 合约但常驻登录态、选点缓存与本地监听端口，实现亚秒级热唤醒。
type standbyController struct {
	rootCtx context.Context
	cfg     standbyConfig

	mu            sync.Mutex
	wakeMu        sync.Mutex
	jwt           string
	providersSpec []*connect.ProviderSpec
	active        bool
	sessCancel    context.CancelFunc
	mc            *connect.RemoteUserNatMultiClient
	dev           tunDevice
	clientID      connect.Id
	clientJWT     string
	lastSettings  *connect.ReliabilitySettings
	lastWakeMs    int64
	lastSleepUnix int64
}

func newStandbyController(
	rootCtx context.Context,
	cfg standbyConfig,
	jwt string,
	providersSpec []*connect.ProviderSpec,
) *standbyController {
	return &standbyController{
		rootCtx:       rootCtx,
		cfg:           cfg,
		jwt:           jwt,
		providersSpec: providersSpec,
	}
}

// applyLowFootprintMultiClientSettings 收缩默认 6+2+Limited 多出口窗口，大幅降低托管额度占用并加速首包握手。
func applyLowFootprintMultiClientSettings(maxExits int) *connect.MultiClientSettings {
	settings := connect.DefaultMultiClientSettings()
	if maxExits <= 0 {
		return settings
	}
	if settings.WindowSizes == nil {
		settings.WindowSizes = map[connect.WindowType]connect.WindowSizeSettings{}
	}
	settings.WindowSizes[connect.WindowTypeQuality] = connect.WindowSizeSettings{
		WindowSizeMin:            1,
		WindowSizeMax:            maxExits,
		WindowSizeHardMax:        maxExits,
		WindowSizeMinIpv6Capable: 1,
		WindowSizeReconnectScale: 1.0,
		KeepHealthiestCount:      1,
	}
	if maxExits <= 2 {
		settings.WindowSizes[connect.WindowTypeSpeed] = connect.WindowSizeSettings{
			WindowSizeMin:     0,
			WindowSizeMax:     0,
			WindowSizeHardMax: 0,
			FixedWindowSize:   0,
		}
		settings.LimitedWindowSizeFraction = 0
		settings.LimitedWindowSizeMax = 0
	} else {
		settings.WindowSizes[connect.WindowTypeSpeed] = connect.WindowSizeSettings{
			WindowSizeMin:            1,
			WindowSizeMax:            1,
			WindowSizeHardMax:        maxExits,
			FixedWindowSize:          1,
			WindowSizeReconnectScale: 1.0,
			KeepHealthiestCount:      0,
		}
		settings.LimitedWindowSizeFraction = 0.25
		settings.LimitedWindowSizeMax = 1
	}
	return settings
}

func applyLowFootprintReliability(mc *connect.RemoteUserNatMultiClient, maxExits int) {
	if mc == nil || maxExits <= 0 {
		return
	}
	s := mc.ReliabilitySettings()
	if s == nil {
		return
	}
	copySettings := *s
	copySettings.StandingReserve = false
	copySettings.BusyProbe = false
	copySettings.EvaluationPoolMultiple = 1
	mc.SetReliabilitySettings(&copySettings)
}

func closeTunIfPossible(dev any) {
	if dev == nil {
		return
	}
	if c, ok := dev.(interface{ Close() error }); ok {
		_ = c.Close()
		return
	}
	if c, ok := dev.(interface{ Close() }); ok {
		c.Close()
	}
}

func (self *standbyController) startSessionLocked() (int64, error) {
	if self.active && self.dev != nil && self.mc != nil {
		return 0, nil
	}

	startedAt := time.Now()
	jwt := self.jwt
	spec := self.providersSpec

	clientJWT, err := authNetworkClient(
		self.rootCtx,
		self.cfg.apiURL,
		jwt,
		&connect.AuthNetworkClientArgs{
			Description: "my device",
			DeviceSpec:  "socks5",
		},
	)
	// 若缓存 JWT 已过期且配置了账密或 authCode，自动重新登录后再认证设备一次
	if err != nil && (self.cfg.authCode != "" || (self.cfg.userAuth != "" && self.cfg.password != "")) {
		var freshJwt string
		var loginErr error
		if self.cfg.authCode != "" {
			freshJwt, loginErr = loginWithAuthCode(self.rootCtx, self.cfg.apiURL, self.cfg.authCode)
		} else {
			freshJwt, loginErr = login(self.rootCtx, self.cfg.apiURL, self.cfg.userAuth, self.cfg.password)
		}
		if loginErr == nil && freshJwt != "" {
			jwt = freshJwt
			self.jwt = freshJwt
			if freshSpec, specErr := resolveProviderSpec(
				self.rootCtx,
				self.cfg.apiURL,
				jwt,
				self.cfg.city,
				self.cfg.country,
				self.cfg.region,
				self.cfg.providerID,
			); specErr == nil {
				spec = freshSpec
				self.providersSpec = freshSpec
			}
			clientJWT, err = authNetworkClient(
				self.rootCtx,
				self.cfg.apiURL,
				jwt,
				&connect.AuthNetworkClientArgs{
					Description: "my device",
					DeviceSpec:  "socks5",
				},
			)
		}
	}
	if err != nil {
		return 0, fmt.Errorf("auth network client failed: %w", err)
	}

	clientID, err := parseByJwtClientId(clientJWT)
	if err != nil {
		return 0, fmt.Errorf("parse byJwt client id failed: %w", err)
	}
	fmt.Println("my clientID:", clientID)

	sessCtx, sessCancel := context.WithCancel(self.rootCtx)

	generator := connect.NewApiMultiClientGenerator(
		sessCtx,
		spec,
		connect.NewClientStrategyWithDefaults(sessCtx),
		[]connect.Id{clientID},
		self.cfg.apiURL,
		clientJWT,
		self.cfg.platformURL,
		"my device",
		"socks5",
		"0.0.0",
		&clientID,
		connect.DefaultClientSettings,
		connect.DefaultApiMultiClientGeneratorSettings(),
	)

	dev, err := connect.CreateTunWithDefaults(sessCtx)
	if err != nil {
		sessCancel()
		return 0, fmt.Errorf("create net tun failed: %w", err)
	}

	mcSettings := applyLowFootprintMultiClientSettings(self.cfg.maxExits)
	mc := connect.NewRemoteUserNatMultiClient(
		sessCtx,
		generator,
		func(source connect.TransferPath, provideMode protocol.ProvideMode, ipPath *connect.IpPath, packet []byte) {
			if _, wErr := dev.Write(packet); wErr != nil && sessCtx.Err() == nil {
				fmt.Println("packet write error:", wErr)
			}
		},
		protocol.ProvideMode_Network,
		mcSettings,
	)

	applyLowFootprintReliability(mc, self.cfg.maxExits)

	if self.lastSettings != nil {
		mc.SetReliabilitySettings(self.lastSettings)
	}
	if self.cfg.reliabilityPath != "" {
		f, pErr := parseReliabilityFile(self.cfg.reliabilityPath)
		if pErr != nil {
			mc.Close()
			closeTunIfPossible(dev)
			sessCancel()
			return 0, fmt.Errorf("reliability settings: %w", pErr)
		}
		merged, mErr := mergeReliabilitySettings(mc.ReliabilitySettings(), *f)
		if mErr != nil {
			mc.Close()
			closeTunIfPossible(dev)
			sessCancel()
			return 0, fmt.Errorf("reliability settings: %w", mErr)
		}
		mc.SetReliabilitySettings(merged)
		fmt.Printf("reliability settings loaded from %s\n", self.cfg.reliabilityPath)
	}
	if self.cfg.resetMetrics {
		mc.ResetReliabilityMetrics()
		fmt.Println("reliability metrics reset")
	}

	source := connect.SourceId(clientID)
	go func() {
		for {
			packet, rErr := dev.Read()
			if rErr == nil {
				mc.SendPacket(
					source,
					protocol.ProvideMode_Network,
					packet,
					time.Second*15,
				)
				continue
			}
			if sessCtx.Err() == nil {
				fmt.Println("read error:", rErr)
			}
			return
		}
	}()

	elapsedMs := time.Since(startedAt).Milliseconds()
	self.mu.Lock()
	self.active = true
	self.sessCancel = sessCancel
	self.mc = mc
	self.dev = dev
	self.clientID = clientID
	self.clientJWT = clientJWT
	self.lastSettings = mc.ReliabilitySettings()
	self.lastWakeMs = elapsedMs
	self.mu.Unlock()

	fmt.Printf("standby session awake in %dms (maxExits=%d)\n", elapsedMs, self.cfg.maxExits)
	return elapsedMs, nil
}

func (self *standbyController) ensureAwake(ctx context.Context) (tunDevice, error) {
	self.mu.Lock()
	if self.active && self.dev != nil {
		d := self.dev
		self.mu.Unlock()
		return d, nil
	}
	self.mu.Unlock()

	self.wakeMu.Lock()
	defer self.wakeMu.Unlock()

	self.mu.Lock()
	if self.active && self.dev != nil {
		d := self.dev
		self.mu.Unlock()
		return d, nil
	}
	self.mu.Unlock()

	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if _, err := self.startSessionLocked(); err != nil {
		return nil, err
	}

	self.mu.Lock()
	defer self.mu.Unlock()
	if self.dev == nil {
		return nil, fmt.Errorf("tun device unavailable after wake")
	}
	return self.dev, nil
}

func (self *standbyController) DialContext(ctx context.Context, network string, addr string) (net.Conn, error) {
	dev, err := self.ensureAwake(ctx)
	if err != nil {
		return nil, err
	}
	return dev.DialContext(ctx, network, addr)
}

func (self *standbyController) Wake(ctx context.Context) (int64, error) {
	self.wakeMu.Lock()
	defer self.wakeMu.Unlock()

	self.mu.Lock()
	if self.active && self.dev != nil {
		self.mu.Unlock()
		return 0, nil
	}
	self.mu.Unlock()

	return self.startSessionLocked()
}

func (self *standbyController) Sleep() (bool, error) {
	self.wakeMu.Lock()
	defer self.wakeMu.Unlock()

	self.mu.Lock()
	if !self.active {
		self.mu.Unlock()
		return false, nil
	}
	sessCancel := self.sessCancel
	mc := self.mc
	dev := self.dev
	clientID := self.clientID
	jwt := self.jwt
	if mc != nil {
		self.lastSettings = mc.ReliabilitySettings()
	}
	self.active = false
	self.sessCancel = nil
	self.mc = nil
	self.dev = nil
	self.clientJWT = ""
	self.lastSleepUnix = time.Now().Unix()
	self.mu.Unlock()

	if sessCancel != nil {
		sessCancel()
	}
	if mc != nil {
		mc.Close()
	}
	closeTunIfPossible(dev)

	// 异步向 BringYour 控制面立刻注销当前 client_id，秒级退回 openTransferBytes
	if jwt != "" && clientID != (connect.Id{}) {
		removeCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		go func(id connect.Id, token string) {
			defer cancel()
			strategy := connect.NewClientStrategyWithDefaults(removeCtx)
			_, _ = connect.HttpPostWithStrategy(
				removeCtx,
				strategy,
				fmt.Sprintf("%s/network/remove-client", self.cfg.apiURL),
				&connect.RemoveNetworkClientArgs{ClientId: id},
				token,
				&connect.RemoveNetworkClientResult{},
				connect.NewNoopApiCallback[*connect.RemoveNetworkClientResult](),
			)
		}(clientID, jwt)
	}

	fmt.Println("standby session entered sleep mode (0 active contracts)")
	return true, nil
}

func (self *standbyController) Status() standbyStatus {
	self.mu.Lock()
	defer self.mu.Unlock()
	cid := ""
	if self.active && self.clientID != (connect.Id{}) {
		cid = self.clientID.String()
	}
	return standbyStatus{
		Sleeping:      !self.active,
		Active:        self.active,
		MaxExits:      self.cfg.maxExits,
		ClientId:      cid,
		Country:       self.cfg.country,
		LastWakeMs:    self.lastWakeMs,
		LastSleepUnix: self.lastSleepUnix,
	}
}

func (self *standbyController) currentMc() *connect.RemoteUserNatMultiClient {
	self.mu.Lock()
	defer self.mu.Unlock()
	return self.mc
}

func (self *standbyController) ReliabilitySettings() *connect.ReliabilitySettings {
	self.mu.Lock()
	mc := self.mc
	last := self.lastSettings
	self.mu.Unlock()
	if mc != nil {
		return mc.ReliabilitySettings()
	}
	if last != nil {
		copySettings := *last
		return &copySettings
	}
	return &connect.ReliabilitySettings{}
}

func (self *standbyController) SetReliabilitySettings(settings *connect.ReliabilitySettings) {
	if settings == nil {
		return
	}
	copySettings := *settings
	self.mu.Lock()
	self.lastSettings = &copySettings
	mc := self.mc
	self.mu.Unlock()
	if mc != nil {
		mc.SetReliabilitySettings(&copySettings)
	}
}

func (self *standbyController) ReliabilityMetrics() *connect.ReliabilityMetricsSnapshot {
	if mc := self.currentMc(); mc != nil {
		return mc.ReliabilityMetrics()
	}
	return &connect.ReliabilityMetricsSnapshot{}
}

func (self *standbyController) ResetReliabilityMetrics() {
	if mc := self.currentMc(); mc != nil {
		mc.ResetReliabilityMetrics()
	}
}

func (self *standbyController) Shuffle() {
	if mc := self.currentMc(); mc != nil {
		mc.Shuffle()
	}
}

func (self *standbyController) ProbeAllExits() int {
	if mc := self.currentMc(); mc != nil {
		return mc.ProbeAllExits()
	}
	return 0
}

func (self *standbyController) Exits() []*connect.ExitInfo {
	if mc := self.currentMc(); mc != nil {
		return mc.Exits()
	}
	return []*connect.ExitInfo{}
}

func (self *standbyController) DropExit(clientId connect.Id) bool {
	if mc := self.currentMc(); mc != nil {
		return mc.DropExit(clientId)
	}
	return false
}

func (self *standbyController) StallExit(clientId connect.Id, stalled bool) bool {
	if mc := self.currentMc(); mc != nil {
		return mc.StallExit(clientId, stalled)
	}
	return false
}

func (self *standbyController) MigrateExit(clientId connect.Id) int {
	if mc := self.currentMc(); mc != nil {
		return mc.MigrateExit(clientId)
	}
	return 0
}

func (self *standbyController) PacketStats() *connect.PacketStats {
	if mc := self.currentMc(); mc != nil {
		return mc.PacketStats()
	}
	return &connect.PacketStats{}
}
