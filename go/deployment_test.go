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
func TestDeploymentAcceptsNonZeroFlashAddress(t *testing.T) {
	raw := []byte(`{"type":"flash-firmware","config":{"mcu_target":"esp-idf/reterminal-e1002","flash_mode":"bin","flash_address":"0x90000","write_policy":"full_image","firmware_size":"4096","flash_baud_rate":115200,"firmware_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}`)
	m, err := ReadDeployment(raw)
	if err != nil {
		t.Fatal(err)
	}
	if m.Address != 0x90000 || m.SizeBytes != 4096 {
		t.Fatalf("got address=%d size=%d", m.Address, m.SizeBytes)
	}
	if _, err := BuildPlan(m); err != nil {
		t.Fatal(err)
	}
}

func TestDeploymentRefusesConflictingIdentities(t *testing.T) {
	raw := []byte(`{"type":"flash-firmware","config":{"mcu_target":"esp-idf/reterminal-e1002","device_id":"113991315","flash_mode":"bin","flash_address":"0x0","write_policy":"full_image","firmware_size":"65560","flash_baud_rate":115200,"firmware_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}`)
	if _, err := ReadDeployment(raw); err == nil {
		t.Fatal("conflicting MCU and SKU accepted")
	}
}

// TestFieldTooltipAndHubCapabilities：Hub v1.2 契约扩展——Field.tooltip 可解析；
// sensecraft_capabilities 留在 Hub config，不投影进 Manifest，也不导致拒绝。
func TestFieldTooltipAndHubCapabilities(t *testing.T) {
	raw := []byte(`{
		"type":"flash-firmware",
		"config":{
			"mcu_target":"esp-idf/sensecap-watcher",
			"flash_mode":"bin",
			"firmware_name":"demo.bin",
			"firmware_size":"12482033",
			"firmware_sha256":"14db16dfc853280aadcb3a5a84037712376605b86d0cd24390cd95d711811b50",
			"flash_address":"0x0",
			"flash_baud_rate":3000000,
			"write_policy":"full_image",
			"full_flash":false,
			"sensecraft_capabilities":["wifi","serial-json-v1"],
			"post_flash_config":{"protocol":"serial-json-v1","app_id":"watcher-sdk-test","schema_version":1,"baud_rate":115200},
			"precheck_fields":[{"key":"wifi_ssid","name":"Wi-Fi 名称","type":"string","required":true,"tooltip":"2.4GHz SSID"}]
		}
	}`)
	m, err := ReadDeployment(raw)
	if err != nil {
		t.Fatalf("Hub block with tooltip/capabilities rejected: %v", err)
	}
	if len(m.PrecheckFields) != 1 || m.PrecheckFields[0].Tooltip != "2.4GHz SSID" {
		t.Fatalf("tooltip not preserved on Field: %+v", m.PrecheckFields)
	}
	// Manifest 不含 Hub 透传元数据
	encoded, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encoded, []byte("sensecraft_capabilities")) {
		t.Fatal("sensecraft_capabilities leaked into Manifest")
	}
	// 未知 Field 键仍拒绝
	bad := []byte(`{"version":1,"target":"esp-idf/sensecap-watcher","format":"esp32s3-factory-bin","address":0,"sizeBytes":12482033,"sha256":"14db16dfc853280aadcb3a5a84037712376605b86d0cd24390cd95d711811b50","baud":3000000,"writePolicy":"full-image","erasePolicy":"touched-sectors","post_flash_config":{"protocol":"serial-json-v1","app_id":"watcher-sdk-test","schema_version":1,"baud_rate":115200},"precheck_fields":[{"key":"wifi_ssid","name":"Wi-Fi","type":"string","info":"legacy"}]}`)
	if _, err := DecodeManifest(bad); err == nil {
		t.Fatal("unknown Field key accepted")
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
