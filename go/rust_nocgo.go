//go:build !cgo && !js

package flash

import (
	"context"
	"errors"
)

func callRust(context.Context, map[string]any, []byte, func(Progress), *operationLog, any) error {
	return errors.New("native Rust hardware operations require CGO_ENABLED=1 and the platform core archive")
}
