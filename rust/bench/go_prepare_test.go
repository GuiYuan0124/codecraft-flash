package flash

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"testing"
)

// Compile this file as a test in the original Go SDK through a go test overlay.
// It calls the same internal compressor and image checks used by FlashLink.
func TestPrepareBenchmark(t *testing.T) {
	raw, err := os.ReadFile(os.Getenv("MCU_MANIFEST"))
	if err != nil {
		t.Fatal(err)
	}
	m, err := ReadDeployment(raw)
	if err != nil {
		t.Fatal(err)
	}
	p, err := BuildPlan(m)
	if err != nil {
		t.Fatal(err)
	}
	img, err := os.ReadFile(os.Getenv("MCU_IMAGE"))
	if err != nil {
		t.Fatal(err)
	}
	pr, err := LookupTarget(p.Target)
	digest := sha256.Sum256(img)
	if err != nil || len(img) != p.SizeBytes || hex.EncodeToString(digest[:]) != p.SHA256 || !hasFactoryLayout(img, pr.LayoutBytes) {
		t.Fatal("image mismatch")
	}
	n := 0
	for _, r := range p.Ranges {
		for offset := r.Offset; offset < r.Offset+r.Length; offset += p.RangeBytes {
			b, _, err := compressChunk(img[offset:min(offset+p.RangeBytes, r.Offset+r.Length)])
			if err != nil {
				t.Fatal(err)
			}
			n += len(b)
		}
	}
	fmt.Println(n)
}
