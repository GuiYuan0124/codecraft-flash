//go:build !js

package flash

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"
)

// This failure is injected after the physical serial write. The chip may have
// consumed the block, so the executor must reconnect and replay the whole range.
type dropDataACK struct {
	Link
	injected bool
}

func (p *dropDataACK) Write(frame []byte, burst int, gap time.Duration) error {
	err := p.Link.Write(frame, burst, gap)
	if err == nil && !p.injected && len(frame) > 3 && frame[0] == 0xc0 && frame[1] == 0 && frame[2] == 0x11 {
		p.injected = true
		return errors.New("acceptance: intentionally dropped first DATA acknowledgement")
	}
	return err
}
func TestPhysicalRangeReplay(t *testing.T) {
	port := os.Getenv("MCU_ACCEPTANCE_PORT")
	if port == "" {
		t.Skip("opt-in physical flash requires a confirmed port and image")
	}
	file, err := os.Open(os.Getenv("MCU_ACCEPTANCE_BIN"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	raw, err := os.ReadFile(os.Getenv("MCU_ACCEPTANCE_MANIFEST"))
	if err != nil {
		t.Fatal(err)
	}
	m, err := ReadDeployment(raw)
	if err != nil {
		t.Fatal(err)
	}
	link := &dropDataACK{Link: &localPort{name: port}}
	r, err := FlashLink(context.Background(), m, file, link, ExecutionOptions{Readback: true})
	if err != nil || !link.injected || r.Retries != 1 || r.ReadbackBytes != r.WriteBytes {
		t.Fatalf("range replay %+v, %v", r, err)
	}
	out, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(os.Getenv("MCU_ACCEPTANCE_RESULT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}
