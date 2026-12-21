//go:build cgo && !js

package flash

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestRustDiagnosticCallbackBeforeDeviceIO(t *testing.T) {
	image := factoryFixture()
	// Also exercise the 230400 preset through the embedded native catalog.
	m, err := DescribeTarget("esp-idf/wio-tracker-l2", "", bytes.NewReader(image), 230400)
	if err != nil {
		t.Fatal(err)
	}
	image[0] ^= 1
	var logs []LogEvent
	_, err = FlashNative(context.Background(), m, bytes.NewReader(image), NativeOptions{Port: "unused", OnLog: func(e LogEvent) { logs = append(logs, e) }})
	if err == nil || len(logs) != 3 || logs[0].Code != "operation.started" || logs[1].Code != "stage.started" ||
		logs[2].Code != "operation.failed" || !strings.Contains(logs[2].Message, "SHA-256") {
		t.Fatalf("unexpected diagnostics %+v, %v", logs, err)
	}
	var failure *FlashError
	// 破坏首字节后体积仍匹配，应命中 sha256 分码（不再合成 image.invalid）。
	if !errors.As(err, &failure) || failure.Code != "image.sha256_mismatch" || failure.Stage != "prepare" || logs[2].FailureCode != failure.Code {
		t.Fatalf("inconsistent SDK failure: %#v, %+v", failure, logs[2])
	}
	for _, e := range logs {
		if e.Operation != "flash" || e.TimestampMs == 0 {
			t.Fatalf("invalid event %+v", e)
		}
	}
}

func TestCoreErrorEnvelope(t *testing.T) {
	for _, tc := range []struct {
		code, stage string
		address     bool
		cleanup     bool
	}{
		{"chip.mismatch", "connect", false, false},
		{"chip.not_detected", "connect", false, false},
		{"transport.io", "write", true, false},
		{"verify.md5_mismatch", "verify", true, true},
	} {
		failure := FlashError{Code: tc.code, Stage: tc.stage, Message: "primary failure"}
		if tc.address {
			addr := 0
			failure.Address = &addr
		}
		if tc.cleanup {
			failure.Cleanup = &FlashError{Code: "reset.failed", Stage: "reset", Message: "Device reset failed"}
		}
		raw, err := json.Marshal(map[string]any{"failure": failure})
		if err != nil {
			t.Fatal(err)
		}
		var got *FlashError
		if !errors.As(decodeCoreResult(raw, nil, "prepare", context.Background()), &got) || got.Code != tc.code || got.Stage != tc.stage ||
			(got.Address != nil) != tc.address || got.Address != nil && *got.Address != 0 || (got.Cleanup != nil) != tc.cleanup ||
			got.Cleanup != nil && got.Cleanup.Code != "reset.failed" {
			t.Fatalf("unexpected failure %+v", got)
		}
	}
}

func TestNativeCancellationRetainsContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := ProbeNative(ctx, "esp/esp32s3", "unused")
	var failure *FlashError
	if !errors.Is(err, context.Canceled) || !errors.As(err, &failure) || failure.Code != "operation.cancelled" {
		t.Fatalf("unexpected cancellation: %v", err)
	}
}

func TestRejectInvalidCoreEnvelope(t *testing.T) {
	for _, raw := range []string{`{}`, `{"error":"old response"}`, `{"failure":{}}`, `{"result":{},"failure":{"code":"bad"}}`} {
		var failure *FlashError
		if err := decodeCoreResult([]byte(raw), nil, "prepare", context.Background()); !errors.As(err, &failure) || failure.Code != "core.internal" {
			t.Fatalf("unexpected decoded error: %v", err)
		}
	}
}
