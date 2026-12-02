//go:build !js

package flash

import (
	"context"
	"io"
)

type NativeOptions struct {
	WriteBlockBytes int
	VerifyOnly      bool
	Port            string
	OnProgress      func(Progress)
	OnLog           func(LogEvent)
	Readback        bool
}

func FlashNative(ctx context.Context, m Manifest, image io.Reader, opts NativeOptions) (r NativeResult, err error) {
	op := "flash"
	if opts.VerifyOnly {
		op = "verify"
	}
	log := startLog(op, opts.OnLog)
	defer func() { log.finish(ctx, err) }()
	if _, err = BuildPlan(m); err != nil {
		return
	}
	if image == nil {
		return r, hostError("image.invalid", "prepare", "Missing firmware image", nil)
	}
	b, err := io.ReadAll(io.LimitReader(image, int64(m.SizeBytes)+1))
	if err != nil {
		err = hostError("image.invalid", "prepare", "Could not read the firmware image", err)
		return
	}
	q := map[string]any{"op": op, "manifest": m, "port": opts.Port, "readback": opts.Readback}
	if opts.WriteBlockBytes != 0 {
		q["writeBlockBytes"] = opts.WriteBlockBytes
	}
	err = callRust(ctx, q, b, opts.OnProgress, log, &r)
	return
}
func ProbeNative(ctx context.Context, target, port string) (r map[string]any, err error) {
	err = callRust(ctx, map[string]any{"op": "probe", "target": target, "port": port}, nil, nil, nil, &r)
	return
}
func VerifyNative(ctx context.Context, m Manifest, image io.Reader, opts NativeOptions) (NativeResult, error) {
	opts.VerifyOnly = true
	return FlashNative(ctx, m, image, opts)
}
