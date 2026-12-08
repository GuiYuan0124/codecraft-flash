package flash

import (
	_ "embed"
	"encoding/json"
	"slices"
)

//go:embed targets.json
var catalog []byte

type USBMatch struct {
	VendorID  int `json:"usbVendorId"`
	ProductID int `json:"usbProductId"`
}

type Profile struct {
	Transport     string    `json:"transport"`
	USB           *USBMatch `json:"usb,omitempty"`
	ID            string    `json:"id"`
	Driver        string    `json:"driver"`
	ChipID        uint16    `json:"chipId"`
	BootOffset    int       `json:"bootOffset"`
	Chip          string    `json:"chip,omitempty"`
	Format        string    `json:"format"`
	LayoutBytes   int       `json:"layoutBytes,omitempty"`
	PhysicalBytes *int      `json:"physicalBytes,omitempty"`
	DefaultBaud   int       `json:"defaultBaud,omitempty"`
	Bauds         []int     `json:"bauds,omitempty"`
	Variants      []string  `json:"variants,omitempty"`
	SKUs          []string  `json:"skus,omitempty"`
	Source        string    `json:"source"`
}

// Targets returns independent copies of all profiles, from the supported MCU catalog.
func Targets() []Profile {
	var profiles []Profile
	if err := json.Unmarshal(catalog, &profiles); err != nil {
		panic(err)
	}
	return profiles
}
func LookupTarget(id string) (Profile, error) {
	for _, p := range Targets() {
		if p.ID == id {
			return p, nil
		}
	}
	return Profile{}, invalidManifest("unknown MCU target")
}
func (p Profile) validVariant(s string) bool {
	return (len(p.Variants) == 0 && s == "") || slices.Contains(p.Variants, s)
}

// DefaultBoardVariant：有 variants 时优先 gx（Indicator 产品默认），否则取列表第一项。
func (p Profile) DefaultBoardVariant() string {
	if len(p.Variants) == 0 {
		return ""
	}
	if slices.Contains(p.Variants, "gx") {
		return "gx"
	}
	return p.Variants[0]
}

// ResolveBoardVariant：显式值须合法；缺省时补 DefaultBoardVariant，避免 Indicator 等板缺 variant 必然失败。
func (p Profile) ResolveBoardVariant(requested string) (string, error) {
	if len(p.Variants) == 0 {
		if requested != "" {
			return "", invalidManifest("Unknown or missing board variant")
		}
		return "", nil
	}
	if requested != "" {
		if !slices.Contains(p.Variants, requested) {
			return "", invalidManifest("Unknown or missing board variant")
		}
		return requested, nil
	}
	return p.DefaultBoardVariant(), nil
}
