package flash

import (
	_ "embed"
	"encoding/json"
	"fmt"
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
	return Profile{}, fmt.Errorf("unknown MCU target %q", id)
}
func (p Profile) validVariant(s string) bool {
	return (len(p.Variants) == 0 && s == "") || slices.Contains(p.Variants, s)
}
