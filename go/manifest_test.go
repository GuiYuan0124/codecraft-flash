package flash

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

func TestSharedPlans(t *testing.T) {
	data, err := os.ReadFile("testdata/plans.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		Base  map[string]any
		Cases []struct {
			Name  string
			Patch map[string]any
			Ok    bool
			Bytes int
		}
	}
	if err = json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, c := range fixtures.Cases {
		t.Run(c.Name, func(t *testing.T) {
			input := map[string]any{}
			for k, v := range fixtures.Base {
				input[k] = v
			}
			for k, v := range c.Patch {
				input[k] = v
			}
			data, _ := json.Marshal(input)
			m, err := DecodeManifest(data)
			if (err == nil) != c.Ok {
				t.Fatalf("unexpected outcome: %v", err)
			}
			if c.Ok {
				p, err := BuildPlan(m)
				if err != nil || p.WriteBytes != c.Bytes {
					t.Fatalf("%+v, %v", p, err)
				}
			}
		})
	}
}
func TestDescribeRejectsForeignImage(t *testing.T) {
	if _, err := Describe(bytes.NewReader(make([]byte, 64)), 3000000); err == nil {
		t.Fatal("accepted arbitrary data")
	}
}
