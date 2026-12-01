package flash

import (
	"bytes"
	"crypto/md5"
	"fmt"
	"time"
)

// The Espressif stub READ_FLASH command streams SLIP packets and consumes
// cumulative byte acknowledgements. Compare in memory; never persist device data.
func (s *session) compareReadback(address int, expected []byte, block int) error {
	if err := s.ack(0xd2, words(uint32(address), uint32(len(expected)), uint32(block), 1), 0); err != nil {
		return err
	}
	pos := 0
	for pos < len(expected) {
		data, err := s.packet(time.Now().Add(5 * time.Second))
		if err != nil {
			return fmt.Errorf("read packet at 0x%x: %w", address+pos, err)
		}
		n := min(block, len(expected)-pos)
		if len(data) != n {
			return fmt.Errorf("read packet at 0x%x: received %d bytes, expected %d", address+pos, len(data), n)
		}
		if !bytes.Equal(data, expected[pos:pos+n]) {
			return fmt.Errorf("flash byte readback mismatch at block 0x%x", address+pos)
		}
		pos += n
		if err = s.port.Write(slip(words(uint32(pos))), 0, 0); err != nil {
			return err
		}
	}
	got, err := s.packet(time.Now().Add(5 * time.Second))
	if err != nil {
		return err
	}
	sum := md5.Sum(expected)
	if !bytes.Equal(got, sum[:]) {
		return fmt.Errorf("readback stream MD5 mismatch at 0x%x", address)
	}
	return nil
}
