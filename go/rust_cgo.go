//go:build cgo && !js

package flash

/*
#cgo darwin,arm64,!codecraft_local_core LDFLAGS: -L${SRCDIR}/prebuilt/darwin_arm64
#cgo darwin,arm64,codecraft_local_core LDFLAGS: -L${SRCDIR}/lib/darwin_arm64
#cgo darwin,amd64,!codecraft_local_core LDFLAGS: -L${SRCDIR}/prebuilt/darwin_amd64
#cgo darwin,amd64,codecraft_local_core LDFLAGS: -L${SRCDIR}/lib/darwin_amd64
#cgo linux,amd64,!codecraft_local_core LDFLAGS: -L${SRCDIR}/prebuilt/linux_amd64
#cgo linux,amd64,codecraft_local_core LDFLAGS: -L${SRCDIR}/lib/linux_amd64
#cgo linux,arm64,!codecraft_local_core LDFLAGS: -L${SRCDIR}/prebuilt/linux_arm64
#cgo linux,arm64,codecraft_local_core LDFLAGS: -L${SRCDIR}/lib/linux_arm64
#cgo darwin LDFLAGS: -lmcu_flash_core -framework IOKit -framework CoreFoundation -liconv
#cgo linux LDFLAGS: -lmcu_flash_core -ludev -ldl -lpthread -lm
#include <stdint.h>
#include <stddef.h>
extern int goMcuProgress(uintptr_t, char*, size_t, size_t, size_t, size_t, size_t, size_t);
extern void goMcuLog(uintptr_t, char*, size_t);
extern char* mcu_flash_run(const void*,size_t,const void*,size_t,uintptr_t,int(*)(uintptr_t,char*,size_t,size_t,size_t,size_t,size_t,size_t),void(*)(uintptr_t,char*,size_t));
extern void mcu_string_free(char*);
static inline char* run_core(const void* q,size_t n,const void* b,size_t l,uintptr_t h,int logs){
    return mcu_flash_run(q,n,b,l,h,goMcuProgress,logs ? goMcuLog : NULL);
}
*/
import "C"
import (
	"context"
	"encoding/json"
	"runtime/cgo"
	"unsafe"
)

type coreObserver struct {
	ctx      context.Context
	progress func(Progress)
	log      *operationLog
	stage    string
}

//export goMcuProgress
func goMcuProgress(handle C.uintptr_t, stage *C.char, length C.size_t, count, stageBytes, total, percent, retries C.size_t) C.int {
	o := cgo.Handle(handle).Value().(*coreObserver)
	if o.ctx.Err() != nil {
		return 0
	}
	if length > 0 {
		name := C.GoStringN(stage, C.int(length))
		if name != "retry" && name != "readback-retry" {
			o.stage = name
		}
	}
	if length > 0 && o.progress != nil {
		o.progress(Progress{Stage: C.GoStringN(stage, C.int(length)), CompletedBytes: int(count), StageBytes: int(stageBytes), TotalBytes: int(total), Percent: int(percent), Retries: int(retries)})
	}
	return 1
}

//export goMcuLog
func goMcuLog(handle C.uintptr_t, ptr *C.char, length C.size_t) {
	observer := cgo.Handle(handle).Value().(*coreObserver)
	var event LogEvent
	if err := json.Unmarshal(C.GoBytes(unsafe.Pointer(ptr), C.int(length)), &event); err == nil {
		observer.stage = event.Stage
		if observer.log != nil {
			observer.log.emit(event)
		}
	}
}

func callRust(ctx context.Context, request map[string]any, image []byte, progress func(Progress), log *operationLog, out any) error {
	if err := ctx.Err(); err != nil {
		return hostError("operation.cancelled", "prepare", "Operation cancelled", err)
	}
	q, err := json.Marshal(request)
	if err != nil {
		return hostError("request.invalid", "prepare", "Invalid SDK request", err)
	}
	observer := &coreObserver{ctx: ctx, progress: progress, log: log, stage: "prepare"}
	h := cgo.NewHandle(observer)
	defer h.Delete()
	var logs C.int
	if (log != nil && log.sink != nil) || (ctx.Done() != nil && request["op"] == "config") {
		logs = 1
	}
	p := C.run_core(unsafe.Pointer(unsafe.SliceData(q)), C.size_t(len(q)), unsafe.Pointer(unsafe.SliceData(image)), C.size_t(len(image)), C.uintptr_t(h), logs)
	if p == nil {
		return hostError("core.internal", observer.stage, "Rust returned an empty response", nil)
	}
	defer C.mcu_string_free(p)
	return decodeCoreResult([]byte(C.GoString(p)), out, observer.stage, ctx)
}

func decodeCoreResult(raw []byte, out any, stage string, ctx context.Context) error {
	var envelope struct {
		Failure *FlashError
		Result  json.RawMessage
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return hostError("core.internal", stage, "Invalid Rust response", err)
	}
	if (envelope.Failure == nil) == (len(envelope.Result) == 0) || string(envelope.Result) == "null" {
		return hostError("core.internal", stage, "Invalid Rust response", nil)
	}
	if envelope.Failure != nil {
		if envelope.Failure.Code == "" || envelope.Failure.Stage == "" || envelope.Failure.Message == "" {
			return hostError("core.internal", stage, "Invalid Rust failure", nil)
		}
		if envelope.Failure.Code == "operation.cancelled" {
			envelope.Failure.cause = ctx.Err()
		}
		return envelope.Failure
	}
	if err := ctx.Err(); err != nil {
		return hostError("operation.cancelled", stage, "Operation cancelled", err)
	}
	if err := json.Unmarshal(envelope.Result, out); err != nil {
		return hostError("core.internal", stage, "Invalid Rust result", err)
	}
	return nil
}
