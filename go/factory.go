package flash

import "encoding/binary"

// ESP-IDF gen_esp32part.py defines 32-byte little-endian partition entries.
// A factory image contains both a bootloader and an image at an application partition.
func hasFactoryLayout(image []byte, p Profile) bool {
	header := func(offset int) bool {
		return offset >= 0 && offset <= len(image)-24 && image[offset] == 0xe9 && binary.LittleEndian.Uint16(image[offset+12:]) == p.ChipID
	}
	if !header(p.BootOffset) {
		return false
	}
	for table := p.BootOffset + 4096; table+32 <= len(image); table += 4096 {
		app := false
		for entry := table; entry+32 <= min(len(image), table+0xc00); entry += 32 {
			b := image[entry : entry+32]
			if binary.LittleEndian.Uint16(b) != 0x50aa {
				break
			}
			start, size := uint64(binary.LittleEndian.Uint32(b[4:])), uint64(binary.LittleEndian.Uint32(b[8:]))
			if start < uint64(table+4096) || size == 0 || start+size > uint64(p.LayoutBytes) {
				app = false
				break
			}
			if b[2] == 0 && size >= 24 && header(int(start)) {
				app = true
			}
		}
		if app {
			return true
		}
	}
	return false
}
