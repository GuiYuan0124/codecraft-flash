package flash

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"time"
)

// Link owns one local serial handle. Read returns raw bytes, including SLIP
// delimiters, or an empty slice on timeout. Close releases the handle for retry.
type Link interface {
	Open(baud int) error
	Close() error
	SetBaud(baud int) error
	Signals(dtr, rts bool) error
	Write(frame []byte, burst int, gap time.Duration) error
	Read(timeout time.Duration) ([]byte, error)
	USB() USBMatch
}
type session struct {
	ctx     context.Context
	port    Link
	watcher bool
	baud    int
	stub    bool
	pending []byte
}

func words(values ...uint32) []byte {
	out := make([]byte, 4*len(values))
	for i, v := range values {
		binary.LittleEndian.PutUint32(out[i*4:], v)
	}
	return out
}
func u32(b []byte) uint32 { return binary.LittleEndian.Uint32(b) }
func xorData(data []byte) byte {
	v := byte(0xef)
	for _, b := range data {
		v ^= b
	}
	return v
}
func slip(packet []byte) []byte {
	out := make([]byte, 1, len(packet)+2)
	out[0] = 0xc0
	for _, b := range packet {
		switch b {
		case 0xc0:
			out = append(out, 0xdb, 0xdc)
		case 0xdb:
			out = append(out, 0xdb, 0xdd)
		default:
			out = append(out, b)
		}
	}
	return append(out, 0xc0)
}
func unescape(b []byte) ([]byte, error) {
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); i++ {
		v := b[i]
		if v == 0xdb {
			i++
			if i >= len(b) {
				return nil, errors.New("truncated SLIP escape")
			}
			switch b[i] {
			case 0xdd:
				v = 0xdb
			case 0xdc:
				v = 0xc0
			default:
				return nil, errors.New("invalid SLIP escape")
			}
		}
		out = append(out, v)
	}
	return out, nil
}
func (s *session) packet(deadline time.Time) ([]byte, error) {
	for {
		if err := s.ctx.Err(); err != nil {
			return nil, err
		}
		start := bytes.IndexByte(s.pending, 0xc0)
		if start < 0 {
			s.pending = nil
		} else {
			s.pending = s.pending[start:]
			end := bytes.IndexByte(s.pending[1:], 0xc0)
			if end == 0 {
				s.pending = s.pending[1:]
				continue
			}
			if end > 0 {
				raw := s.pending[1 : end+1]
				s.pending = s.pending[end+2:]
				return unescape(raw)
			}
			if len(s.pending) > 131100 {
				return nil, errors.New("oversized ESP reply")
			}
		}
		left := time.Until(deadline)
		if left <= 0 {
			return nil, errors.New("serial reply timed out")
		}
		b, err := s.port.Read(min(left, 250*time.Millisecond))
		if err != nil {
			return nil, err
		}
		s.pending = append(s.pending, b...)
	}
}
func (s *session) command(op byte, data []byte, sum byte, timeout time.Duration) (uint32, []byte, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, nil, err
	}
	b := make([]byte, 8+len(data))
	b[1] = op
	binary.LittleEndian.PutUint16(b[2:], uint16(len(data)))
	b[4] = sum
	copy(b[8:], data)
	frame := slip(b)
	var burst int
	var gap time.Duration
	if s.watcher && len(frame) > 64 {
		burst = 64
		gap = 1500 * time.Microsecond
		if s.baud >= 2000000 {
			burst = 256
			gap = 250 * time.Microsecond
		}
	}
	if err := s.port.Write(frame, burst, gap); err != nil {
		return 0, nil, fmt.Errorf("ESP command 0x%02x write: %w", op, err)
	}
	deadline := time.Now().Add(timeout)
	for {
		resp, err := s.packet(deadline)
		if err != nil {
			return 0, nil, fmt.Errorf("ESP command 0x%02x: %w", op, err)
		}
		if len(resp) < 8 || resp[0] != 1 || resp[1] != op {
			continue
		}
		n := int(binary.LittleEndian.Uint16(resp[2:]))
		if n != len(resp)-8 {
			return 0, nil, errors.New("ESP reply length mismatch")
		}
		status := 4
		if s.stub {
			status = 2
		}
		// S3 ROM also emits 2-byte status for some commands; requests with
		// data have a known data length, followed by 2 or 4 status bytes.
		payload := 0
		switch op {
		case 0x14:
			payload = 20
		case 0x13:
			payload = 16
		}
		if n == payload+2 {
			status = 2
		}
		if n != payload+status {
			return 0, nil, fmt.Errorf("ESP command 0x%02x reply size %d", op, n)
		}
		if resp[8+payload] != 0 {
			return 0, nil, fmt.Errorf("ESP command 0x%02x device status %02x/%02x", op, resp[8+payload], resp[9+payload])
		}
		return u32(resp[4:]), resp[8 : 8+payload], nil
	}
}
func (s *session) ack(op byte, data []byte, sum byte) error {
	_, _, err := s.command(op, data, sum, 5*time.Second)
	return err
}
func (s *session) reg(addr uint32) (uint32, error) {
	v, _, err := s.command(0x0a, words(addr), 0, 2*time.Second)
	return v, err
}
func (s *session) setReg(addr, v, mask uint32) error { return s.ack(0x09, words(addr, v, mask, 0), 0) }
func pause(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

type signalStep struct {
	dtr, rts bool
	wait     time.Duration
}

func (s *session) signals(steps []signalStep) error {
	for _, step := range steps {
		if err := s.port.Signals(step.dtr, step.rts); err != nil {
			return err
		}
		if step.wait > 0 {
			if err := pause(s.ctx, step.wait); err != nil {
				return err
			}
		}
	}
	return nil
}
func (s *session) synchronize() error {
	const settle = 100 * time.Millisecond
	// Espressif esptool USBJTAGSerialReset and ClassicReset line sequences.
	steps := []signalStep{{false, true, settle}, {true, false, 50 * time.Millisecond}, {false, false, 0}}
	if s.port.USB() == (USBMatch{0x303a, 0x1001}) {
		steps = []signalStep{{false, false, settle}, {true, false, settle}, {true, true, 0}, {false, true, settle}, {false, false, 0}}
	}
	sync := append([]byte{0x07, 0x07, 0x12, 0x20}, bytes.Repeat([]byte{0x55}, 32)...)
	var err error
	for reset := 0; reset < 3; reset++ {
		if err = s.signals(steps); err != nil {
			return err
		}
		s.pending = nil
		for retry := 0; retry < 3; retry++ {
			_, _, err = s.command(0x08, sync, 0, 300*time.Millisecond)
			if err == nil {
				return nil
			}
			if s.ctx.Err() != nil {
				return s.ctx.Err()
			}
		}
	}
	return fmt.Errorf("ROM sync: %w", err)
}
