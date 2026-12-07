//go:build cgo && !js

package flash

import (
	"bytes"
	"context"
	"errors"
	"testing"
)

func TestArduinoNativeInspectAndPreflight(t *testing.T) {
	image := []byte(":020000000C945E\n:00000001FF\n")
	p, err := InspectArduino(context.Background(), GroveBeginnerKit, bytes.NewReader(image))
	if err != nil || p.Status != "validated" || p.FirmwareBytes != 2 || p.BlockBytes != 128 || p.Backend != "rust-native" {
		t.Fatalf("inspect: %+v %v", p, err)
	}
	for _, board := range []ArduinoTarget{GroveBeginnerKit, WioTerminal} {
		_, err := FlashArduino(context.Background(), board, bytes.NewBufferString(":00000001FF"), ArduinoOptions{Port: "unused", OnLog: func(LogEvent) {}})
		var detail *FlashError
		if !errors.As(err, &detail) || detail.Code != "arduino.image_invalid" || detail.Stage != "prepare" {
			t.Fatalf("%s preflight: %v", board, err)
		}
	}
}
