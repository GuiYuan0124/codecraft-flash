//go:build !js

package flash

import (
	"context"

	"fmt"
	"go.bug.st/serial"
	"go.bug.st/serial/enumerator"
	"io"
	"strconv"

	"time"
)

type NativeOptions struct {
	WriteBlockBytes int
	VerifyOnly      bool
	Port            string
	OnProgress      func(Progress)
	OnLog           func(LogEvent)
	Readback        bool
}
type localPort struct {
	name string
	usb  USBMatch
	port serial.Port
	baud int
}

func (p *localPort) USB() USBMatch { return p.usb }
func (p *localPort) Open(baud int) error {
	ports, err := enumerator.GetDetailedPortsList()
	if err != nil {
		return fmt.Errorf("enumerate local programming port: %w", err)
	}
	p.usb = USBMatch{}
	for _, dev := range ports {
		if dev.Name == p.name {
			vid, _ := strconv.ParseUint(dev.VID, 16, 16)
			pid, _ := strconv.ParseUint(dev.PID, 16, 16)
			p.usb = USBMatch{int(vid), int(pid)}
			break
		}
	}
	p.baud = baud
	p.port, err = serial.Open(p.name, &serial.Mode{BaudRate: baud, InitialStatusBits: &serial.ModemOutputBits{}})
	return err
}
func (p *localPort) Close() error {
	if p.port == nil {
		return nil
	}
	err := p.port.Close()
	p.port = nil
	return err
}
func (p *localPort) SetBaud(rate int) error {
	if err := p.port.SetMode(&serial.Mode{BaudRate: rate}); err != nil {
		return err
	}
	p.baud = rate
	return nil
}
func (p *localPort) Signals(dtr, rts bool) error {
	if err := p.port.SetDTR(dtr); err != nil {
		return err
	}
	return p.port.SetRTS(rts)
}
func (p *localPort) Read(timeout time.Duration) ([]byte, error) {
	if err := p.port.SetReadTimeout(max(time.Millisecond, timeout)); err != nil {
		return nil, err
	}
	buf := make([]byte, 4096)
	n, err := p.port.Read(buf)
	return buf[:n], err
}
func (p *localPort) Write(frame []byte, burst int, gap time.Duration) error {
	for len(frame) > 0 {
		n := len(frame)
		if burst > 0 {
			n = min(n, burst)
		}
		sent, err := p.port.Write(frame[:n])
		if err != nil {
			return err
		}
		if sent == 0 {
			return io.ErrShortWrite
		}
		frame = frame[sent:]
		if burst > 0 {
			if p.baud >= 2000000 {
				if err := p.port.Drain(); err != nil {
					return err
				}
			}
			time.Sleep(time.Duration(sent)*10*time.Second/time.Duration(p.baud) + gap)
		}
	}
	return nil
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
	b, err := io.ReadAll(io.LimitReader(image, int64(m.SizeBytes)+1))
	if err != nil {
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
