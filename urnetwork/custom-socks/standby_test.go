//go:build dev

package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/urnetwork/connect"
)

func TestApplyLowFootprintMultiClientSettings(t *testing.T) {
	settings := applyLowFootprintMultiClientSettings(2)
	q := settings.WindowSizes[connect.WindowTypeQuality]
	if q.WindowSizeMin != 1 || q.WindowSizeMax != 2 || q.WindowSizeHardMax != 2 {
		t.Fatalf("unexpected quality window: %+v", q)
	}
	sp := settings.WindowSizes[connect.WindowTypeSpeed]
	if sp.WindowSizeMax != 0 || sp.FixedWindowSize != 0 {
		t.Fatalf("expected speed window disabled for maxExits=2, got %+v", sp)
	}
	if settings.LimitedWindowSizeMax != 0 || settings.LimitedWindowSizeFraction != 0 {
		t.Fatalf("expected limited window disabled for maxExits=2, got max=%d frac=%v", settings.LimitedWindowSizeMax, settings.LimitedWindowSizeFraction)
	}

	def := applyLowFootprintMultiClientSettings(0)
	if def.WindowSizes[connect.WindowTypeQuality].WindowSizeMax < 2 {
		t.Fatalf("expected default quality window when maxExits=0, got %+v", def.WindowSizes[connect.WindowTypeQuality])
	}
}

func TestStandbyControllerSleepingIsNilSafe(t *testing.T) {
	ctrl := newStandbyController(
		context.Background(),
		standbyConfig{country: "United Kingdom", maxExits: 2},
		"dummy-jwt",
		nil,
	)

	status := ctrl.Status()
	if !status.Sleeping || status.Active {
		t.Fatalf("expected sleeping status, got %+v", status)
	}
	if exits := ctrl.Exits(); len(exits) != 0 {
		t.Fatalf("expected empty exits while sleeping, got %d", len(exits))
	}
	if metrics := ctrl.ReliabilityMetrics(); metrics == nil {
		t.Fatal("expected non-nil ReliabilityMetrics snapshot while sleeping")
	}
	if stats := ctrl.PacketStats(); stats == nil {
		t.Fatal("expected non-nil PacketStats while sleeping")
	}
	if ctrl.ProbeAllExits() != 0 {
		t.Fatal("expected 0 probed exits while sleeping")
	}
	ctrl.Shuffle()
	if slept, err := ctrl.Sleep(); err != nil || slept {
		t.Fatalf("idempotent Sleep() = (%v, %v), want (false, nil)", slept, err)
	}
}

func TestControlServerStatusAndStandbyActions(t *testing.T) {
	ctrl := newStandbyController(
		context.Background(),
		standbyConfig{country: "United States", maxExits: 2},
		"dummy-jwt",
		nil,
	)
	_, srv := startTestControl(t, ctrl)

	resp, err := http.Get(srv.URL + "/status")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /status = %d, want 200", resp.StatusCode)
	}
	var st standbyStatus
	if err := json.NewDecoder(resp.Body).Decode(&st); err != nil {
		t.Fatal(err)
	}
	if !st.Sleeping || st.Country != "United States" || st.MaxExits != 2 {
		t.Fatalf("unexpected /status payload: %+v", st)
	}

	sleepResp, err := http.Post(srv.URL+"/actions", "application/json", strings.NewReader(`{"action":"sleep"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer sleepResp.Body.Close()
	if sleepResp.StatusCode != http.StatusOK {
		t.Fatalf("POST sleep = %d, want 200", sleepResp.StatusCode)
	}
	var actionOut map[string]any
	if err := json.NewDecoder(sleepResp.Body).Decode(&actionOut); err != nil {
		t.Fatal(err)
	}
	if actionOut["ok"] != true || actionOut["sleeping"] != true {
		t.Fatalf("unexpected sleep response: %+v", actionOut)
	}
}
