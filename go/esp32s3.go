package flash

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

//go:embed assets/esp32s3.json
var stubJSON []byte

type stubImage struct {
	Entry      uint32
	Text, Data []byte
	TextStart  uint32 `json:"text_start"`
	DataStart  uint32 `json:"data_start"`
}

func (s *session) uploadStub(block int) error {
	var stub stubImage
	if err := json.Unmarshal(stubJSON, &stub); err != nil {
		return err
	}
	for _, part := range []struct {
		addr uint32
		data []byte
	}{{stub.TextStart, stub.Text}, {stub.DataStart, stub.Data}} {
		n := (len(part.data) + block - 1) / block
		if err := s.ack(0x05, words(uint32(len(part.data)), uint32(n), uint32(block), part.addr), 0); err != nil {
			return err
		}
		for i := 0; i < n; i++ {
			chunk := part.data[i*block : min(len(part.data), (i+1)*block)]
			if err := s.ack(0x07, append(words(uint32(len(chunk)), uint32(i), 0, 0), chunk...), xorData(chunk)); err != nil {
				return err
			}
		}
	}
	if err := s.ack(0x06, words(0, stub.Entry), 0); err != nil {
		return err
	}
	greeting, err := s.packet(time.Now().Add(3 * time.Second))
	if err != nil {
		return err
	}
	if !bytes.Equal(greeting, []byte("OHAI")) {
		return errors.New("invalid RAM stub greeting")
	}
	s.stub = true
	return nil
}

// S3 SPI1 registers and RDID transaction match Espressif esptool ESP32S3ROM
// and run_spiflash_command. Restore the user's SPI transaction registers.
func (s *session) capacity() (size int, err error) {
	const base = 0x60002000
	const usr = base + 0x18
	const usr2 = base + 0x20
	params := []struct{ addr, value uint32 }{{base + 0x28, 23}, {usr, 1<<31 | 1<<28}, {usr2, 7<<28 | 0x9f}, {base + 0x58, 0}, {base, 1 << 18}}
	old, err := s.reg(usr)
	if err != nil {
		return 0, err
	}
	old2, err := s.reg(usr2)
	if err != nil {
		return 0, err
	}
	defer func() {
		e := s.setReg(usr, old, ^uint32(0))
		e2 := s.setReg(usr2, old2, ^uint32(0))
		err = errors.Join(err, e, e2)
	}()
	for _, p := range params {
		if err := s.setReg(p.addr, p.value, ^uint32(0)); err != nil {
			return 0, err
		}
	}
	for i := 0; i < 10; i++ {
		v, err := s.reg(base)
		if err != nil {
			return 0, err
		}
		if v&(1<<18) != 0 {
			continue
		}
		id, err := s.reg(base + 0x58)
		if err != nil {
			return 0, err
		}
		code := (id >> 16) & 255
		if code >= 0x34 && code <= 0x3a {
			code -= 0x20
		}
		if code >= 0x20 && code <= 0x22 {
			code -= 6
		}
		if code < 0x14 || code > 0x1c {
			return 0, fmt.Errorf("unknown JEDEC capacity code 0x%02x", code)
		}
		return 1 << code, nil
	}
	return 0, errors.New("SPI RDID timeout")
}

var targetRefused = errors.New("target refused")

func refuse(reason string) error { return fmt.Errorf("%w: %s", targetRefused, reason) }

type identity struct{ low, high uint32 }

func (s *session) connect(profile Profile, plan Plan, previous *identity) (identity, int, int, error) {
	var id identity
	s.baud = 115200
	s.stub = false
	s.pending = nil
	if err := s.port.Open(s.baud); err != nil {
		return id, 0, 0, err
	}
	if profile.USB != nil && *profile.USB != s.port.USB() {
		return id, 0, 0, refuse("serial bridge does not match target profile")
	}
	if err := s.synchronize(); err != nil {
		return id, 0, 0, err
	}
	_, si, err := s.command(0x14, nil, 0, 2*time.Second)
	if err != nil {
		return id, 0, 0, err
	}
	// GET_SECURITY_INFO: flags, SPI_BOOT_CRYPT_CNT, seven key purposes, chip ID, ECO.
	if len(si) != 20 || u32(si[12:]) != 9 || u32(si)&5 != 0 || si[4] != 0 {
		return id, 0, 0, refuse("unexpected chip or protected ESP32-S3")
	}
	id.low, err = s.reg(0x60007044)
	if err != nil {
		return id, 0, 0, fmt.Errorf("read ROM identity: %w", err)
	}
	id.high, err = s.reg(0x60007048)
	if err != nil {
		return id, 0, 0, err
	}
	id.high &= 65535
	if previous != nil && *previous != id {
		return id, 0, 0, refuse("device changed during retry")
	}
	usb := s.port.USB()
	ramBlock := 0x1800
	flashBlock := plan.BlockBytes
	if usb == (USBMatch{0x303a, 9}) {
		ramBlock = 2048
		flashBlock = min(flashBlock, 2048)
	}
	if s.watcher {
		ramBlock = 64
	}
	if err = s.uploadStub(ramBlock); err != nil {
		return id, 0, 0, err
	}
	if plan.Baud != s.baud {
		if err = s.ack(0x0f, words(uint32(plan.Baud), uint32(s.baud)), 0); err != nil {
			return id, 0, 0, err
		}
		if err = s.port.SetBaud(plan.Baud); err != nil {
			return id, 0, 0, err
		}
		s.baud = plan.Baud
		s.pending = nil
		if err = pause(s.ctx, 50*time.Millisecond); err != nil {
			return id, 0, 0, err
		}
	}
	capacity, err := s.capacity()
	if err != nil {
		return id, 0, 0, fmt.Errorf("read JEDEC capacity at %d: %w", s.baud, err)
	}
	if capacity < profile.LayoutBytes || (profile.PhysicalBytes != nil && capacity != *profile.PhysicalBytes) {
		return id, 0, 0, fmt.Errorf("%w: physical capacity mismatch: detected %d", targetRefused, capacity)
	}
	err = s.ack(0x0b, words(0, uint32(capacity), 65536, 4096, 256, 65535), 0)
	return id, capacity, flashBlock, err
}
