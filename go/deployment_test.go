package flash

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"reflect"
	"testing"
)

func TestTargetPublicationRoundTrip(t *testing.T) {
	image := make([]byte, 65536+32)
	for _, start := range []int{0, 65536} {
		image[start] = 0xe9
		image[start+12] = 9
	}
	table := image[32768:]
	binary.LittleEndian.PutUint16(table, 0x50aa)
	binary.LittleEndian.PutUint32(table[4:], 65536)
	binary.LittleEndian.PutUint32(table[8:], 1<<20)
	for _, p := range Targets() {
		targetImage := append([]byte(nil), image...)
		targetImage[0] = 0
		for _, at := range []int{p.BootOffset, 65536} {
			targetImage[at] = 0xe9
			binary.LittleEndian.PutUint16(targetImage[at+12:], p.ChipID)
		}
		variants := p.Variants
		if len(variants) == 0 {
			variants = []string{""}
		}
		for _, variant := range variants {
			t.Run(p.ID+"/"+variant, func(t *testing.T) {
				m, err := DescribeTarget(p.ID, variant, bytes.NewReader(targetImage), 0)
				if err != nil {
					t.Fatal(err)
				}
				b, err := DeploymentBlock(m, "", "firmware.bin", "")
				if err != nil {
					t.Fatal(err)
				}
				raw, err := json.Marshal(map[string]any{"deployment": map[string]any{"blocks": []any{b}}})
				if err != nil {
					t.Fatal(err)
				}
				back, err := ReadDeployment(raw)
				if err != nil || !reflect.DeepEqual(m, back) {
					t.Fatalf("round trip: %+v, %v", back, err)
				}
				if m.Baud != p.DefaultBaud {
					t.Fatal("default baud drift")
				}
			})
		}
	}
	if _, err := DescribeTarget("esp-idf/sensecap-watcher", "", bytes.NewReader(image[65536:]), 0); err == nil {
		t.Fatal("application-only image accepted")
	}
}
func TestDeploymentRefusesConflictingIdentities(t *testing.T) {
	raw := []byte(`{"type":"flash-firmware","config":{"mcu_target":"esp-idf/reterminal-e1002","device_id":"113991315","flash_mode":"bin","flash_address":"0x0","write_policy":"full_image","firmware_size":"65560","flash_baud_rate":115200,"firmware_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}`)
	if _, err := ReadDeployment(raw); err == nil {
		t.Fatal("conflicting MCU and SKU accepted")
	}
}

func factoryFixture() []byte {
	image := make([]byte, 65536+97)
	for _, i := range []int{0, 65536} {
		image[i] = 0xe9
		image[i+12] = 9
	}
	table := image[32768:]
	binary.LittleEndian.PutUint16(table, 0x50aa)
	binary.LittleEndian.PutUint32(table[4:8], 65536)
	binary.LittleEndian.PutUint32(table[8:12], 1048576)
	return image
}
