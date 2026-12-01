package flash

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"testing"
	"time"
)

type simPort struct {
	usb                             USBMatch
	q                               []byte
	chip, flags, crypt, cap, unit   uint32
	opens, writes, ends             int
	corrupt, drop, swap, shortReply bool
	addr, seq, expected             int
	compressed, memory              bytes.Buffer
}

func (p *simPort) USB() USBMatch { return p.usb }
func (p *simPort) Open(int) error {
	p.q = nil
	p.opens++
	if p.swap && p.opens > 1 {
		p.unit++
	}
	return nil
}
func (p *simPort) Close() error             { return nil }
func (p *simPort) SetBaud(int) error        { return nil }
func (p *simPort) Signals(bool, bool) error { return nil }
func (p *simPort) Read(time.Duration) ([]byte, error) {
	if len(p.q) == 0 {
		return nil, errors.New("no simulated reply")
	}
	n := min(7, len(p.q))
	v := p.q[:n]
	p.q = p.q[n:]
	return v, nil
}
func (p *simPort) Write(frame []byte, burst int, gap time.Duration) error {
	b, err := unescape(frame[1 : len(frame)-1])
	if err != nil {
		return err
	}
	if len(b) < 8 || int(binary.LittleEndian.Uint16(b[2:])) != len(b)-8 {
		return errors.New("bad command size")
	}
	op, body := b[1], b[8:]
	var val uint32
	var data []byte
	switch op {
	case 0x14:
		data = words(p.flags, 0, 0, p.chip, 0)
		data[4] = byte(p.crypt)
	case 0x0a:
		switch u32(body) {
		case 0x60002058:
			val = p.cap<<16 | 0x40ef
		case 0x60007044:
			val = p.unit
		}
	case 0x10:
		p.writes++
		p.expected = int(u32(body))
		p.addr = int(u32(body[12:]))
		p.seq = 0
		p.compressed.Reset()
	case 0x11:
		if p.drop {
			p.drop = false
			return errors.New("test transport dropped ACK")
		}
		if int(u32(body[4:])) != p.seq || xorData(body[16:]) != b[4] || int(u32(body)) != len(body)-16 {
			return errors.New("bad data block")
		}
		p.seq++
		p.compressed.Write(body[16:])
	case 0x12:
		zr, err := zlib.NewReader(&p.compressed)
		if err != nil {
			return err
		}
		raw, err := io.ReadAll(zr)
		if err != nil {
			return err
		}
		zr.Close()
		if len(raw) != p.expected {
			return errors.New("uncompressed size mismatch")
		}
		if p.memory.Len() < p.addr+len(raw) {
			p.memory.Write(make([]byte, p.addr+len(raw)-p.memory.Len()))
		}
		copy(p.memory.Bytes()[p.addr:], raw)
		p.ends++
	case 0x13:
		start, n := int(u32(body)), int(u32(body[4:]))
		sum := md5.Sum(p.memory.Bytes()[start : start+n])
		if p.corrupt {
			sum[0]++
		}
		data = sum[:]
	}
	data = append(data, 0, 0)
	if p.shortReply && op == 0x13 {
		data = data[:3]
	}
	reply := append([]byte{1, op, byte(len(data)), 0}, words(val)...)
	p.q = append(p.q, slip(append(reply, data...))...)
	if op == 6 {
		p.q = append(p.q, slip([]byte("OHAI"))...)
	}
	return nil
}
func factoryFixture() []byte {
	image := make([]byte, 65536+97)
	for _, i := range []int{0, 65536} {
		image[i] = 0xe9
		image[i+12] = 9
	}
	table := image[32768:]
	binary.LittleEndian.PutUint16(table, 0x50aa)
	copy(table[4:], words(65536, 1048576))
	return image
}
func TestSharedExecutor(t *testing.T) {
	image := factoryFixture()
	for _, p := range Targets() {
		variant := ""
		if len(p.Variants) > 0 {
			variant = p.Variants[0]
		}
		m, err := DescribeTarget(p.ID, variant, bytes.NewReader(image), 0)
		if err != nil {
			t.Fatal(err)
		}
		sim := &simPort{chip: 9, cap: uint32(23), unit: 111}
		if *p.PhysicalBytes == 16<<20 {
			sim.cap = 24
		}
		if *p.PhysicalBytes == 32<<20 {
			sim.cap = 25
		}
		if p.USB != nil {
			sim.usb = *p.USB
		}
		var events []Progress
		r, err := FlashLink(context.Background(), m, bytes.NewReader(image), sim, ExecutionOptions{
			Progress: func(p Progress) { events = append(events, p) },
		})
		if err != nil || r.Status != "verified" || sim.ends != 1 {
			t.Fatalf("%s %v %+v", p.ID, err, r)
		}
		if len(events) < 5 || events[0].Stage != "prepare" || events[len(events)-1].Stage != "done" || events[len(events)-1].Percent != 100 {
			t.Fatalf("%s unexpected progress: %+v", p.ID, events)
		}
		for i, e := range events {
			if (i > 0 && e.Percent < events[i-1].Percent) || (e.Stage != "done" && e.Percent >= 100) ||
				((e.Stage == "write" || e.Stage == "verify") && e.TotalBytes != len(image)) {
				t.Fatalf("%s invalid progress event: %+v", p.ID, e)
			}
		}
	}
}
func TestFailClosedAndRetry(t *testing.T) {
	image := factoryFixture()
	m, _ := DescribeTarget("esp-idf/wio-tracker-l2", "", bytes.NewReader(image), 115200)
	m.WritePolicy = "selected-ranges"
	m.Ranges = []Region{{65536, len(image) - 65536}}
	for _, tc := range []struct {
		name   string
		edit   func(*simPort)
		ok     bool
		writes int
	}{
		{"wrong chip", func(s *simPort) { s.chip = 5 }, false, 0}, {"protected", func(s *simPort) { s.flags = 1 }, false, 0},
		{"encrypted", func(s *simPort) { s.crypt = 1 }, false, 0}, {"capacity", func(s *simPort) { s.cap = 25 }, false, 0},
		{"md5", func(s *simPort) { s.corrupt = true }, false, 1}, {"short response", func(s *simPort) { s.shortReply = true }, false, 1},
		{"retry", func(s *simPort) { s.drop = true }, true, 2}, {"changed board", func(s *simPort) { s.drop = true; s.swap = true }, false, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &simPort{chip: 9, cap: 24}
			tc.edit(s)
			r, err := FlashLink(context.Background(), m, bytes.NewReader(image), s, ExecutionOptions{})
			if (err == nil) != tc.ok || s.writes != tc.writes || (tc.ok && (r.Retries != 1 || s.addr != 65536)) {
				t.Fatalf("%v %+v writes %d", err, r, s.writes)
			}
		})
	}
	bad := bytes.Clone(image)
	bad[0] = 0
	for _, digest := range [][32]byte{sha256.Sum256(image), sha256.Sum256(bad)} {
		s := &simPort{}
		m.SHA256 = hex.EncodeToString(digest[:])
		_, err := FlashLink(context.Background(), m, bytes.NewReader(bad), s, ExecutionOptions{})
		if err == nil || s.opens != 0 {
			t.Fatal("invalid image reached serial")
		}
	}
}
