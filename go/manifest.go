// Package flash describes MCU factory images and builds an explicit deployment plan.
package flash

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"slices"
	"strings"
)

// Retained for rc.1 callers. New code uses LookupTarget.
const Capacity = 32 * 1024 * 1024
const Target = "esp-idf/sensecap-watcher"

type Region struct {
	Offset int `json:"offset"`
	Length int `json:"length"`
}
type EraseRange struct {
	Region
	EraseEnd int `json:"eraseEnd"`
}
type Provision struct {
	Protocol      string `json:"protocol"`
	AppID         string `json:"app_id"`
	SchemaVersion int    `json:"schema_version"`
	BaudRate      int    `json:"baud_rate"`
}
type Field struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Type     string `json:"type"`
	Secret   bool   `json:"secret,omitempty"`
	Required bool   `json:"required,omitempty"`
	Default  any    `json:"default,omitempty"`
}
type Manifest struct {
	Variant         string     `json:"variant,omitempty"`
	Version         int        `json:"version"`
	Target          string     `json:"target"`
	Format          string     `json:"format"`
	Address         int        `json:"address"`
	SizeBytes       int        `json:"sizeBytes"`
	SHA256          string     `json:"sha256"`
	Baud            int        `json:"baud"`
	WritePolicy     string     `json:"writePolicy"`
	ErasePolicy     string     `json:"erasePolicy"`
	Ranges          []Region   `json:"ranges,omitempty"`
	RangeBytes      *int       `json:"rangeBytes,omitempty"`
	BlockBytes      *int       `json:"blockBytes,omitempty"`
	MaxRetries      *int       `json:"maxRetries,omitempty"`
	PostFlashConfig *Provision `json:"post_flash_config,omitempty"`
	PrecheckFields  []Field    `json:"precheck_fields,omitempty"`
}
type Plan struct {
	Target      string       `json:"target"`
	Variant     string       `json:"variant,omitempty"`
	Address     int          `json:"address"`
	SizeBytes   int          `json:"sizeBytes"`
	Baud        int          `json:"baud"`
	SHA256      string       `json:"sha256"`
	WritePolicy string       `json:"writePolicy"`
	WriteBytes  int          `json:"writeBytes"`
	RangeBytes  int          `json:"rangeBytes"`
	BlockBytes  int          `json:"blockBytes"`
	MaxRetries  int          `json:"maxRetries"`
	Ranges      []EraseRange `json:"ranges"`
}

// Describe retains the original Watcher-only call. Use DescribeTarget for new publications.
func Describe(image io.Reader, baud int) (Manifest, error) {
	return DescribeTarget(Target, "", image, baud)
}

func DescribeTarget(target, variant string, image io.Reader, baud int) (Manifest, error) {
	profile, err := LookupTarget(target)
	if err != nil {
		return Manifest{}, err
	}
	if profile.Driver != "esp-rom" {
		return Manifest{}, fmt.Errorf("%s requires %s", target, profile.Driver)
	}
	if baud == 0 {
		baud = profile.DefaultBaud
	}
	data, err := io.ReadAll(io.LimitReader(image, int64(profile.LayoutBytes)+1))
	if err != nil {
		return Manifest{}, err
	}
	if len(data) > profile.LayoutBytes || !hasFactoryLayout(data, profile.LayoutBytes) {
		return Manifest{}, errors.New("expected complete ESP32-S3 factory BIN with a bootloader, partition table and application")
	}
	digest := sha256.Sum256(data)
	m := Manifest{Version: 1, Target: target, Variant: variant, Format: profile.Format, SizeBytes: len(data), SHA256: hex.EncodeToString(digest[:]), Baud: baud, WritePolicy: "full-image", ErasePolicy: "touched-sectors"}
	_, err = BuildPlan(m)
	return m, err
}

// checkKeys enforces case-sensitive names and JSON presence before unmarshalling into Go structs.
func checkKeys(input any, required, optional string) (map[string]any, error) {
	obj, ok := input.(map[string]any)
	if !ok {
		return nil, errors.New("expected object")
	}
	names := map[string]bool{}
	for _, key := range strings.Fields(required) {
		if obj[key] == nil {
			return nil, fmt.Errorf("missing field %s", key)
		}
		names[key] = true
	}
	for _, key := range strings.Fields(optional) {
		names[key] = true
	}
	for key, v := range obj {
		if !names[key] || v == nil {
			return nil, fmt.Errorf("invalid field %s", key)
		}
	}
	return obj, nil
}

// DecodeManifest accepts a JSON object and performs the same value checks as the Web reader.
func DecodeManifest(data []byte) (Manifest, error) {
	var input any
	if err := json.Unmarshal(data, &input); err != nil {
		return Manifest{}, err
	}
	obj, err := checkKeys(input, "version target format address sizeBytes sha256 baud writePolicy erasePolicy", "variant ranges rangeBytes blockBytes maxRetries post_flash_config precheck_fields")
	if err != nil {
		return Manifest{}, err
	}
	if v, present := obj["variant"]; present && v == "" {
		return Manifest{}, errors.New("empty board variant")
	}
	if spec, ok := obj["post_flash_config"]; ok {
		if _, err = checkKeys(spec, "protocol app_id schema_version baud_rate", ""); err != nil {
			return Manifest{}, err
		}
	}
	for _, list := range []struct{ key, required, optional string }{
		{"ranges", "offset length", ""}, {"precheck_fields", "key name type", "required secret default"},
	} {
		raw, ok := obj[list.key]
		if !ok {
			continue
		}
		items, ok := raw.([]any)
		if !ok {
			return Manifest{}, fmt.Errorf("%s must be an array", list.key)
		}
		for _, item := range items {
			if _, err = checkKeys(item, list.required, list.optional); err != nil {
				return Manifest{}, err
			}
		}
	}
	// JS parses numerically integral JSON such as 2e6 as integers too.
	normalized, err := json.Marshal(obj)
	if err != nil {
		return Manifest{}, err
	}
	var m Manifest
	if err = json.Unmarshal(normalized, &m); err != nil {
		return Manifest{}, err
	}
	_, err = BuildPlan(m)
	return m, err
}

func option(v *int, fallback int) int {
	if v != nil {
		return *v
	}
	return fallback
}

var hexDigest = regexp.MustCompile("^[0-9a-f]{64}$")
var appID = regexp.MustCompile("^[A-Za-z0-9_.-]{1,96}$")
var fieldKey = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_]{0,63}$")

func validateConfig(m Manifest) error {
	p := m.PostFlashConfig
	if p == nil && m.PrecheckFields == nil {
		return nil
	}
	if p == nil || p.Protocol != "serial-json-v1" || !appID.MatchString(p.AppID) || p.SchemaVersion < 1 || p.SchemaVersion > 65535 || p.BaudRate < 9600 || p.BaudRate > 921600 || len(m.PrecheckFields) < 1 || len(m.PrecheckFields) > 64 {
		return errors.New("invalid provisioning declaration")
	}
	seen := map[string]bool{"prototype": true, "constructor": true}
	for _, f := range m.PrecheckFields {
		if seen[f.Key] || !fieldKey.MatchString(f.Key) || strings.TrimSpace(f.Name) == "" || (f.Type != "string" && f.Type != "integer") {
			return fmt.Errorf("invalid configuration field %q", f.Key)
		}
		seen[f.Key] = true
		if f.Default != nil {
			b, err := json.Marshal(f.Default)
			if err != nil || f.Secret {
				return errors.New("invalid public field default")
			}
			var v any
			if err = json.Unmarshal(b, &v); err != nil {
				return err
			}
			switch n := v.(type) {
			case string:
				if f.Type != "string" {
					return errors.New("expected integer default")
				}
			case float64:
				if f.Type != "integer" || n != math.Trunc(n) || math.Abs(n) > 9007199254740991 {
					return errors.New("invalid integer default")
				}
			default:
				return errors.New("invalid default type")
			}
		}
	}
	return nil
}
func BuildPlan(m Manifest) (Plan, error) {
	profile, err := LookupTarget(m.Target)
	if err != nil {
		return Plan{}, err
	}
	if m.Version != 1 || profile.Driver != "esp-rom" || !profile.validVariant(m.Variant) || m.Format != profile.Format || m.Address != 0 || m.ErasePolicy != "touched-sectors" || m.SizeBytes < 24 || m.SizeBytes > profile.LayoutBytes || !hexDigest.MatchString(m.SHA256) || !slices.Contains(profile.Bauds, m.Baud) {
		return Plan{}, errors.New("unsupported or invalid image manifest")
	}
	if err := validateConfig(m); err != nil {
		return Plan{}, err
	}
	p := Plan{Target: m.Target, Variant: m.Variant, Address: m.Address, SizeBytes: m.SizeBytes, Baud: m.Baud, SHA256: m.SHA256, WritePolicy: m.WritePolicy, RangeBytes: option(m.RangeBytes, 262144), BlockBytes: option(m.BlockBytes, 4096), MaxRetries: option(m.MaxRetries, 2)}
	switch p.RangeBytes {
	case 65536, 131072, 262144, 524288:
	default:
		return Plan{}, errors.New("unsupported compression range size")
	}
	switch p.BlockBytes {
	case 1024, 2048, 4096:
	default:
		return Plan{}, errors.New("unsupported protocol block size")
	}
	if p.MaxRetries < 0 || p.MaxRetries > 3 {
		return Plan{}, errors.New("invalid retry limit")
	}
	ranges := m.Ranges
	switch {
	case m.WritePolicy == "full-image" && ranges == nil:
		ranges = []Region{{0, m.SizeBytes}}
	case m.WritePolicy == "selected-ranges" && len(ranges) > 0 && len(ranges) <= 256:
	default:
		return Plan{}, errors.New("write policy and ranges disagree")
	}
	previous := 0
	for _, r := range ranges {
		if r.Offset < previous || r.Offset%4096 != 0 || r.Offset >= m.SizeBytes || r.Length < 1 || r.Length > m.SizeBytes-r.Offset {
			return Plan{}, errors.New("invalid or overlapping range")
		}
		end := r.Offset + r.Length
		if end != m.SizeBytes && end%4096 != 0 {
			return Plan{}, errors.New("internal range must end at sector boundary")
		}
		p.Ranges = append(p.Ranges, EraseRange{r, ((end + 4095) / 4096) * 4096})
		p.WriteBytes += r.Length
		previous = end
	}
	return p, nil
}

// DeploymentBlock produces the proposed Hub config object. The host owns upload and authentication.
func DeploymentBlock(m Manifest, sku, name, url string) (map[string]any, error) {
	if _, err := BuildPlan(m); err != nil {
		return nil, err
	}
	profile, _ := LookupTarget(m.Target)
	if name == "" {
		return nil, errors.New("missing image name")
	}
	if sku != "" {
		if len(profile.SKUs) > 0 && !slices.Contains(profile.SKUs, sku) {
			return nil, errors.New("SKU and MCU target disagree")
		}
		for _, p := range Targets() {
			if p.ID != m.Target && slices.Contains(p.SKUs, sku) {
				return nil, errors.New("SKU belongs to another target")
			}
		}
	}
	c := map[string]any{"mcu_target": m.Target, "flash_mode": "bin", "firmware_name": name, "firmware_size": fmt.Sprint(m.SizeBytes), "firmware_sha256": m.SHA256, "flash_address": "0x0", "flash_baud_rate": m.Baud, "write_policy": strings.ReplaceAll(m.WritePolicy, "-", "_"), "full_flash": false}
	if sku != "" {
		c["device_id"] = sku
	}
	if m.Variant != "" {
		c["mcu_variant"] = m.Variant
	}
	if url != "" {
		c["firmware_url"] = url
	}
	if m.Ranges != nil {
		c["flash_ranges"] = m.Ranges
	}
	if m.BlockBytes != nil {
		c["flash_block_bytes"] = *m.BlockBytes
	}
	if m.RangeBytes != nil {
		c["flash_range_bytes"] = *m.RangeBytes
	}
	if m.MaxRetries != nil {
		c["flash_max_retries"] = *m.MaxRetries
	}
	if m.PostFlashConfig != nil {
		c["post_flash_config"] = m.PostFlashConfig
		c["precheck_fields"] = m.PrecheckFields
	}
	return map[string]any{"type": "flash-firmware", "config": c}, nil
}
