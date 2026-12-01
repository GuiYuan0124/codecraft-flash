//go:build cgo && !js

package flash

import (
	"bytes"
	"context"
	"strings"
	"testing"
)

func TestRustDiagnosticCallbackBeforeDeviceIO(t *testing.T) {
	image := factoryFixture()
	m, err := DescribeTarget("esp-idf/wio-tracker-l2", "", bytes.NewReader(image), 115200)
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
	for _, e := range logs {
		if e.Operation != "flash" || e.TimestampMs == 0 {
			t.Fatalf("invalid event %+v", e)
		}
	}
}
