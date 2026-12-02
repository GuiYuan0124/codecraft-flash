package flash

import (
	"context"
	"errors"
	"time"
)

// LogEvent is one ordered diagnostic for a single operation. Address is the
// start of the affected Flash interval, including a valid address of zero.
type LogEvent struct {
	TimestampMs int64  `json:"timestampMs"`
	Operation   string `json:"operation"`
	Level       string `json:"level"`
	Stage       string `json:"stage"`
	Code        string `json:"code"`
	Message     string `json:"message"`
	FailureCode string `json:"failureCode,omitempty"`
	Address     *int   `json:"address,omitempty"`
}

type operationLog struct {
	operation string
	stage     string
	sink      func(LogEvent)
}

func startLog(operation string, sink func(LogEvent)) *operationLog {
	l := &operationLog{operation: operation, stage: "prepare", sink: sink}
	l.emit(LogEvent{Stage: "prepare", Level: "info", Code: "operation.started", Message: "Operation started"})
	return l
}
func (l *operationLog) emit(e LogEvent) {
	if l.sink == nil {
		return
	}
	e.TimestampMs = time.Now().UnixMilli()
	e.Operation = l.operation
	l.stage = e.Stage
	// User diagnostics are observational, including across a cgo callback.
	defer func() { _ = recover() }()
	l.sink(e)
}
func (l *operationLog) finish(ctx context.Context, err error) {
	if l.sink == nil {
		return
	}
	event := LogEvent{Stage: "done", Level: "info", Code: "operation.completed", Message: "Operation completed"}
	if err != nil {
		event.Stage, event.Level, event.Code = l.stage, "error", "operation.failed"
		event.Message = "Operation failed during " + l.stage
		var failure *FlashError
		if errors.As(err, &failure) {
			event.FailureCode, event.Stage, event.Message, event.Address = failure.Code, failure.Stage, failure.Message, failure.Address
			if failure.Code == "operation.cancelled" {
				event.Code, event.Level = "operation.cancelled", "warn"
			}
		} else if ctx.Err() != nil {
			event.Code, event.FailureCode, event.Level, event.Message = "operation.cancelled", "operation.cancelled", "warn", "Operation cancelled"
		}
	}
	l.emit(event)
}
