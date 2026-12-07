//go:build !js

package flash

import (
	"context"
	"io"
)

type ArduinoTarget string

const (
	WioTerminal      ArduinoTarget = "arduino/wio-terminal"
	GroveBeginnerKit ArduinoTarget = "arduino/grove-beginner-kit"
)

type ArduinoImage struct {
	Target        ArduinoTarget `json:"target"`
	Chip          string        `json:"chip"`
	Format        string        `json:"format"`
	SHA256        string        `json:"sha256"`
	Address       int           `json:"address"`
	FileBytes     int           `json:"fileBytes"`
	FirmwareBytes int           `json:"firmwareBytes"`
	BlockBytes    int           `json:"blockBytes"`
	Backend       string        `json:"backend"`
	Status        string        `json:"status"`
}
type ArduinoResult struct {
	ArduinoImage
	ProgrammedBytes int   `json:"programmedBytes"`
	VerifiedBytes   int   `json:"verifiedBytes"`
	ConnectMs       int64 `json:"connectMs"`
	WriteMs         int64 `json:"writeMs"`
	VerifyMs        int64 `json:"verifyMs"`
	ElapsedMs       int64 `json:"elapsedMs"`
}
type ArduinoOptions struct {
	Port       string
	OnLog      func(LogEvent)
	OnProgress func(Progress)
}

func arduinoBytes(input io.Reader) ([]byte, error) {
	if input == nil {
		return nil, hostError("arduino.image_invalid", "prepare", "Missing Arduino application image", nil)
	}
	data, err := io.ReadAll(io.LimitReader(input, 1024*1024+1))
	if err != nil || len(data) > 1024*1024 {
		return nil, hostError("arduino.image_invalid", "prepare", "Could not read Arduino application image", err)
	}
	return data, nil
}
func InspectArduino(ctx context.Context, target ArduinoTarget, input io.Reader) (result ArduinoImage, err error) {
	data, err := arduinoBytes(input)
	if err != nil {
		return result, err
	}
	err = callRust(ctx, map[string]any{"op": "arduino-inspect", "port": "offline", "target": target}, data, nil, nil, &result)
	return
}
func FlashArduino(ctx context.Context, target ArduinoTarget, input io.Reader, opts ArduinoOptions) (result ArduinoResult, err error) {
	log := startLog("arduino.flash", opts.OnLog)
	defer func() { log.finish(ctx, err) }()
	data, err := arduinoBytes(input)
	if err != nil {
		return result, err
	}
	err = callRust(ctx, map[string]any{"op": "arduino-flash", "target": target, "port": opts.Port}, data, opts.OnProgress, log, &result)
	return
}
