//go:build js && wasm

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	flash "github.com/Seeed-Solution/codecraft-flash/go"
	"syscall/js"
	"time"
)

type bridge struct{ usb flash.USBMatch }
type reply struct {
	value js.Value
	err   error
}

func call(op string, args ...any) (js.Value, error) {
	ch := make(chan reply, 1)
	done := js.FuncOf(func(_ js.Value, v []js.Value) any { ch <- reply{value: v[0]}; return nil })
	fail := js.FuncOf(func(_ js.Value, v []js.Value) any {
		message := v[0].String()
		if v[0].Type() == js.TypeObject && v[0].Get("message").Type() == js.TypeString {
			message = v[0].Get("message").String()
		}
		ch <- reply{err: errors.New(message)}
		return nil
	})
	params := append([]any{op}, args...)
	promise := js.Global().Call("mcuIO", params...)
	promise.Call("then", done, fail)
	r := <-ch
	done.Release()
	fail.Release()
	return r.value, r.err
}
func (p bridge) USB() flash.USBMatch     { return p.usb }
func (p bridge) Open(rate int) error     { _, e := call("open", rate); return e }
func (p bridge) Close() error            { _, e := call("close"); return e }
func (p bridge) SetBaud(rate int) error  { _, e := call("baud", rate); return e }
func (p bridge) Signals(d, r bool) error { _, e := call("signals", d, r); return e }
func (p bridge) Write(data []byte, burst int, gap time.Duration) error {
	a := js.Global().Get("Uint8Array").New(len(data))
	js.CopyBytesToJS(a, data)
	_, e := call("write", a, burst, float64(gap)/float64(time.Millisecond))
	return e
}
func (p bridge) Read(timeout time.Duration) ([]byte, error) {
	v, e := call("read", float64(timeout)/float64(time.Millisecond))
	if e != nil {
		return nil, e
	}
	b := make([]byte, v.Get("byteLength").Int())
	js.CopyBytesToGo(b, v)
	return b, nil
}
func main() {
	js.Global().Set("mcuStart", js.FuncOf(func(_ js.Value, args []js.Value) any {
		input := args[0]
		go func() {
			finish := func(err error, result flash.NativeResult) {
				if err != nil {
					js.Global().Call("mcuFinish", err.Error(), "")
					return
				}
				b, e := json.Marshal(result)
				if e != nil {
					js.Global().Call("mcuFinish", e.Error(), "")
					return
				}
				js.Global().Call("mcuFinish", "", string(b))
			}
			m, err := flash.DecodeManifest([]byte(input.Get("manifest").String()))
			if err != nil {
				finish(err, flash.NativeResult{})
				return
			}
			v := input.Get("bytes")
			if v.Get("byteLength").Int() != m.SizeBytes {
				finish(errors.New("image size mismatch"), flash.NativeResult{})
				return
			}
			data := make([]byte, m.SizeBytes)
			js.CopyBytesToGo(data, v)
			link := bridge{flash.USBMatch{VendorID: input.Get("vid").Int(), ProductID: input.Get("pid").Int()}}
			progress := func(p flash.Progress) { js.Global().Call("mcuProgress", p.Stage, p.CompletedBytes, p.Retries) }
			r, err := flash.FlashLink(context.Background(), m, bytes.NewReader(data), link, flash.ExecutionOptions{Progress: progress, Readback: input.Get("readback").Bool(), VerifyOnly: input.Get("verifyOnly").Bool()})
			finish(err, r)
		}()
		return nil
	}))
	select {}
}
