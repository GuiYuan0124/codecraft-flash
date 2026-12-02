//go:build !js

package flash

import (
	"context"
	"crypto/rand"
	"encoding/hex"
)

type ConfigResult struct {
	Status         string `json:"status"`
	RebootVerified bool   `json:"rebootVerified"`
	Fields         int    `json:"fields"`
	Backend        string `json:"backend"`
}

func ConfigureNative(ctx context.Context, m Manifest, values map[string]any, opts NativeOptions, verifyReboot bool) (result ConfigResult, err error) {
	log := startLog("config", opts.OnLog)
	defer func() { log.finish(ctx, err) }()
	var nonce [16]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		err = hostError("core.internal", "prepare", "Could not initialize configuration request", err)
		return
	}
	request := map[string]any{"op": "config", "manifest": m, "values": values, "port": opts.Port, "verifyReboot": verifyReboot, "nonce": hex.EncodeToString(nonce[:])}
	err = callRust(ctx, request, nil, opts.OnProgress, log, &result)
	return
}
