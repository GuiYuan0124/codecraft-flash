//go:build !cgo && !js

package flash

import (
	"context"
)

func callRust(context.Context, map[string]any, []byte, func(Progress), *operationLog, any) error {
	return hostError("core.unavailable", "prepare", "Native Rust hardware operations require CGO_ENABLED=1 and the platform core archive", nil)
}
