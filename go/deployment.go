package flash

import (
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"
)

// ReadDeployment accepts an SDK manifest, a CodeCraft release, or a Hub document with one firmware block.
// Hub flash-firmware.config 可含 sensecraft_capabilities（string[]）：广场/CLI 透传元数据。
// 本函数只投影烧录所需键到 Manifest，不因该键拒绝文档，也不把它写入 Manifest。
func ReadDeployment(data []byte) (Manifest, error) {
	var doc map[string]any
	if err := json.Unmarshal(data, &doc); err != nil {
		return Manifest{}, hostError("manifest.invalid", "prepare", "Invalid deployment JSON", err)
	}
	if doc["kind"] == "firmware-release" {
		return readRelease(doc)
	}
	if _, ok := doc["version"]; ok {
		if _, present := doc["target"]; present {
			return DecodeManifest(data)
		}
	}
	var blocks []any
	if d, ok := doc["deployment"].(map[string]any); ok {
		blocks, _ = d["blocks"].([]any)
	} else if doc["type"] == "flash-firmware" {
		blocks = []any{doc}
	}
	var selected map[string]any
	for _, raw := range blocks {
		b, ok := raw.(map[string]any)
		if !ok || b["type"] != "flash-firmware" {
			continue
		}
		if selected != nil {
			return Manifest{}, invalidManifest("multiple flash-firmware blocks")
		}
		selected = b
	}
	c, ok := selected["config"].(map[string]any)
	if !ok {
		return Manifest{}, invalidManifest("expected one flash-firmware block")
	}
	if c["flash_mode"] != "bin" {
		return Manifest{}, invalidManifest("expected flash_mode bin")
	}
	// 多段 Muse/full_flash 由上层 flashSegments 编排；单块投影仍拒绝这两项标志。
	for _, k := range []string{"muse_gadget", "full_flash"} {
		if v, ok := c[k]; ok && v != false {
			return Manifest{}, invalidManifest("unsupported " + k)
		}
	}
	flashAddress, err := parseFlashAddress(c["flash_address"])
	if err != nil {
		return Manifest{}, invalidManifest("invalid flash_address")
	}
	if v, ok := c["erase_policy"]; ok && v != "touched_sectors" {
		return Manifest{}, invalidManifest("unsupported erase policy")
	}
	target, explicit := c["mcu_target"].(string)
	sku, hasSKU := c["device_id"].(string)
	if v, ok := c["mcu_target"]; ok && (!explicit || v == "") {
		return Manifest{}, invalidManifest("invalid MCU target")
	}
	if _, ok := c["device_id"]; ok && (!hasSKU || sku == "") {
		return Manifest{}, invalidManifest("invalid device SKU")
	}
	for _, p := range Targets() {
		if slices.Contains(p.SKUs, sku) {
			if explicit && p.ID != target {
				return Manifest{}, invalidManifest("SKU and MCU target disagree")
			}
			target = p.ID
			break
		}
	}
	profile, err := LookupTarget(target)
	if err != nil {
		return Manifest{}, err
	}
	if hasSKU && len(profile.SKUs) > 0 && !slices.Contains(profile.SKUs, sku) {
		return Manifest{}, invalidManifest("unknown SKU for MCU target")
	}
	sizeText, _ := c["firmware_size"].(string)
	size, err := strconv.Atoi(sizeText)
	if err != nil || size <= 0 || strconv.Itoa(size) != sizeText {
		return Manifest{}, invalidManifest("invalid firmware size")
	}
	var policy string
	switch c["write_policy"] {
	case "full_image":
		policy = "full-image"
	case "quick_upgrade":
		policy = "quick-upgrade"
	case "selected_ranges":
		policy = "selected-ranges"
	default:
		return Manifest{}, invalidManifest("unsupported write policy")
	}
	m := map[string]any{"version": 1, "target": target, "format": profile.Format, "address": flashAddress, "sizeBytes": size, "sha256": c["firmware_sha256"], "baud": c["flash_baud_rate"], "writePolicy": policy, "erasePolicy": "touched-sectors"}
	for external, internal := range map[string]string{"mcu_variant": "variant", "flash_ranges": "ranges", "flash_upgrade_ranges": "upgradeRanges", "flash_range_bytes": "rangeBytes", "flash_block_bytes": "blockBytes", "flash_max_retries": "maxRetries", "precheck_fields": "precheck_fields", "post_flash_config": "post_flash_config"} {
		if v, ok := c[external]; ok {
			m[internal] = v
		}
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return Manifest{}, hostError("manifest.invalid", "prepare", "Invalid manifest fields", err)
	}
	return DecodeManifest(raw)
}

// parseFlashAddress 解析 Hub flash_address（0x0 / 0x90000）为芯片绝对字节地址。
func parseFlashAddress(raw any) (int, error) {
	s, ok := raw.(string)
	if !ok || strings.TrimSpace(s) == "" {
		if raw == nil {
			return 0, nil
		}
		return 0, invalidManifest("flash_address must be a hex string")
	}
	s = strings.TrimSpace(s)
	base, text := 10, s
	if strings.HasPrefix(s, "0x") || strings.HasPrefix(s, "0X") {
		base, text = 16, s[2:]
	}
	n, err := strconv.ParseUint(text, base, 63)
	if err != nil {
		return 0, err
	}
	return int(n), nil
}
func readRelease(doc map[string]any) (Manifest, error) {
	target, _ := doc["target"].(string)
	p, err := LookupTarget(target)
	if err != nil {
		return Manifest{}, err
	}
	layout, _ := doc["layout"].(map[string]any)
	image, _ := doc["image"].(map[string]any)
	r, _ := layout["write_range"].(map[string]any)
	size, sizeOK := image["size"].(float64)
	capacity, ok := layout["flash_capacity"].(float64)
	capacityOK := ok && capacity == float64(p.LayoutBytes)
	if strings.HasPrefix(p.ID, "esp/") {
		capacityOK = ok && sizeOK && capacity >= size && capacity <= float64(p.LayoutBytes) && capacity == math.Trunc(capacity)
	}

	if (doc["schema_version"] != float64(1) && doc["schema_version"] != float64(2)) ||
		doc["format"] != "bin" || doc["purpose"] != "factory" || layout["chip"] != strings.TrimSuffix(p.Format, "-factory-bin") ||
		layout["format"] != "bin" || layout["purpose"] != "factory" || layout["address_space"] != "flash" ||
		layout["base_address"] != float64(0) || !capacityOK ||
		!sizeOK || r["start"] != float64(0) || r["end"] != size {
		return Manifest{}, invalidManifest("release layout conflicts with MCU profile")
	}
	m := map[string]any{"version": 1, "target": target, "format": p.Format, "address": 0, "sizeBytes": size, "sha256": image["sha256"], "baud": p.DefaultBaud, "writePolicy": "full-image", "erasePolicy": "touched-sectors"}
	if doc["variant"] != nil {
		m["variant"] = doc["variant"]
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return Manifest{}, hostError("manifest.invalid", "prepare", "Invalid manifest fields", err)
	}
	return DecodeManifest(raw)
}
