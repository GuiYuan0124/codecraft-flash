package flash

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"time"
)

type DeviceDigest struct {
	Region
	MD5 string `json:"md5"`
}
type NativeResult struct {
	FrameRetries        int     `json:"frameRetries"`
	RangeReplays        int     `json:"rangeReplays"`
	PrepareMs           float64 `json:"prepareMs"`
	ConnectionRetries   int     `json:"connectionRetries"`
	Operation           string  `json:"operation"`
	ProgrammedBytes     int     `json:"programmedBytes"`
	ReadbackRetries     int     `json:"readbackRetries"`
	ReadbackBauds       []int   `json:"readbackBauds,omitempty"`
	ReadbackBlocks      []int   `json:"readbackBlockBytes,omitempty"`
	ReadbackBytes       int     `json:"readbackBytes"`
	ReadbackMs          float64 `json:"readbackMs"`
	EffectiveBlockBytes int     `json:"effectiveBlockBytes"`
	Plan
	Status          string         `json:"status"`
	Backend         string         `json:"backend"`
	CapacityBytes   int            `json:"capacityBytes"`
	Digests         []DeviceDigest `json:"digests"`
	CompressedBytes int            `json:"compressedBytes"`
	Retries         int            `json:"retries"`
	ConnectMs       float64        `json:"connectMs"`
	WriteMs         float64        `json:"writeMs"`
	VerifyMs        float64        `json:"verifyMs"`
	ElapsedMs       float64        `json:"elapsedMs"`
}

// Progress reports confirmed image work. Percent reaches 100 after successful reset.
type Progress struct {
	Stage          string `json:"stage"`
	CompletedBytes int    `json:"completedBytes"`
	StageBytes     int    `json:"stageBytes"` // Confirmed bytes in the active phase.
	TotalBytes     int    `json:"totalBytes"` // Selected bytes, or zero for an unmetered phase.
	Percent        int    `json:"percent"`    // Overall work percentage.
	Retries        int    `json:"retries"`
}

func compressChunk(data []byte) ([]byte, int, error) {
	aligned := (len(data) + 3) &^ 3
	var buffer bytes.Buffer
	w, err := zlib.NewWriterLevel(&buffer, zlib.BestCompression)
	if err != nil {
		return nil, 0, err
	}
	if _, err = w.Write(data); err != nil {
		return nil, 0, err
	}
	if _, err = w.Write(bytes.Repeat([]byte{255}, aligned-len(data))); err != nil {
		return nil, 0, err
	}
	if err = w.Close(); err != nil {
		return nil, 0, err
	}
	return buffer.Bytes(), aligned, nil
}
func (s *session) writeChunk(address, aligned, block int, compressed []byte) error {
	blocks := (len(compressed) + block - 1) / block
	if err := s.ack(0x10, words(uint32(aligned), uint32(blocks), uint32(block), uint32(address)), 0); err != nil {
		return err
	}
	for seq := 0; seq < blocks; seq++ {
		data := compressed[seq*block : min((seq+1)*block, len(compressed))]
		if err := s.ack(0x11, append(words(uint32(len(data)), uint32(seq), 0, 0), data...), xorData(data)); err != nil {
			return err
		}
	}
	return s.ack(0x12, words(1), 0)
}
func ms(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }

type ExecutionOptions struct {
	OnLog      func(LogEvent)
	VerifyOnly bool
	Progress   func(Progress)
	Readback   bool
}

// FlashLink is the shared native and WebAssembly executor. The caller binds a
// confirmed port. The core owns open/close, range replay and device validation.
func FlashLink(ctx context.Context, m Manifest, image io.Reader, port Link, opts ExecutionOptions) (result NativeResult, err error) {
	op := "flash"
	if opts.VerifyOnly {
		op = "verify"
	}
	log := startLog(op, opts.OnLog)
	defer func() { log.finish(ctx, err) }()
	plan, err := BuildPlan(m)
	if err != nil {
		return result, err
	}
	profile, err := LookupTarget(plan.Target)
	if err != nil {
		return result, err
	}
	completed, verifiedBytes := 0, 0
	passes := 1
	if !opts.VerifyOnly {
		passes++
	}
	if opts.Readback {
		passes++
	}
	phase := ""
	notify := func(stage string) {
		if stage != "retry" && stage != "readback-retry" && phase != stage {
			phase = stage
			if stage != "done" {
				log.emit(LogEvent{Stage: stage, Level: "info", Code: "stage.started", Message: "Starting " + stage})
			}
		}
		if opts.Progress == nil {
			return
		}
		p := Progress{Stage: stage, CompletedBytes: completed,
			Percent: int(min(99, int64(completed+verifiedBytes+result.ReadbackBytes)*100/int64(plan.WriteBytes*passes))),
			Retries: result.Retries + result.ConnectionRetries + result.ReadbackRetries}
		switch phase {
		case "write":
			p.StageBytes, p.TotalBytes = completed, plan.WriteBytes
		case "verify":
			p.StageBytes, p.TotalBytes = verifiedBytes, plan.WriteBytes
		case "readback":
			p.StageBytes, p.TotalBytes = result.ReadbackBytes, plan.WriteBytes
		case "done":
			p.Percent = 100
		}
		opts.Progress(p)
	}
	notify("prepare")
	data, err := io.ReadAll(io.LimitReader(image, int64(plan.SizeBytes)+1))
	if err != nil {
		return result, err
	}
	sum := sha256.Sum256(data)
	if len(data) != plan.SizeBytes || hex.EncodeToString(sum[:]) != plan.SHA256 || !hasFactoryLayout(data, profile.LayoutBytes) {
		return result, errors.New("firmware size, SHA-256 or factory layout mismatch")
	}
	s := session{ctx: ctx, port: port, watcher: profile.Transport == "watcher-bottom"}
	result.Plan = plan
	result.Backend = "go-esp32s3"
	notify("connect")
	start := time.Now()
	ready := false
	defer func() {
		if err != nil && opts.VerifyOnly && ready && ctx.Err() == nil {
			// A failed comparison made no flash changes. Release the device back to its application.
			resetErr := s.signals([]signalStep{{false, true, 100 * time.Millisecond}, {false, false, 0}})
			err = errors.Join(err, resetErr)
		}
		if e := port.Close(); e != nil {
			err = errors.Join(err, e)
		}
		if err != nil {
			result.Status = "failed"
		} else {
			notify("done")
		}
	}()
	connect := func(p Plan, expected *identity) (identity, int, int, error) {
		for attempt := 0; ; attempt++ {
			id, capacity, block, e := s.connect(profile, p, expected)
			if e == nil || errors.Is(e, targetRefused) || attempt >= min(p.MaxRetries, 2) || ctx.Err() != nil {
				return id, capacity, block, e
			}
			result.ConnectionRetries++
			log.emit(LogEvent{Stage: "connect", Level: "warn", Code: "connect.retry", Message: e.Error()})
			notify("retry")
			if e := port.Close(); e != nil {
				return id, 0, 0, e
			}
			if e := pause(ctx, 350*time.Millisecond); e != nil {
				return id, 0, 0, e
			}
		}
	}
	id, capacity, block, err := connect(plan, nil)
	if err != nil {
		return result, fmt.Errorf("connect: %w", err)
	}
	ready = true
	connected := time.Now()
	if log.sink != nil {
		log.emit(LogEvent{Stage: "connect", Level: "info", Code: "device.identified", Message: fmt.Sprintf("ESP32-S3, %d flash bytes, %d baud, %d-byte write blocks", capacity, plan.Baud, block)})
	}
	result.CapacityBytes = capacity
	result.EffectiveBlockBytes = block
	result.Operation = "flash"
	if opts.VerifyOnly {
		result.Operation = "verify"
	} else {
		notify("write")
		for _, r := range plan.Ranges {
			end := r.Offset + r.Length
			for address := r.Offset; address < end; address += plan.RangeBytes {
				raw := data[address:min(address+plan.RangeBytes, end)]
				compressed, aligned, err := compressChunk(raw)
				if err != nil {
					return result, err
				}
				for attempt := 0; ; attempt++ {
					err = s.writeChunk(address, aligned, block, compressed)
					if err == nil {
						break
					}
					if ctx.Err() != nil {
						return result, ctx.Err()
					}
					if attempt >= plan.MaxRetries {
						return result, fmt.Errorf("write range at 0x%x: %w", address, err)
					}
					result.Retries++
					log.emit(LogEvent{Stage: "write", Level: "warn", Code: "write.range_retry", Address: &address, Message: err.Error()})
					notify("retry")
					if err := port.Close(); err != nil {
						return result, err
					}
					if err := pause(ctx, 200*time.Millisecond); err != nil {
						return result, err
					}
					_, _, block, err = connect(plan, &id)
					if err != nil {
						return result, fmt.Errorf("reconnect at 0x%x: %w", address, err)
					}
				}
				completed += len(raw)
				notify("write")
				result.CompressedBytes += len(compressed)
			}
		}

	}
	result.ProgrammedBytes = completed
	written := time.Now()
	notify("verify")
	for _, r := range plan.Ranges {
		expected := md5.Sum(data[r.Offset : r.Offset+r.Length])
		timeout := 5*time.Second + time.Duration(r.Length)*12*time.Second/(1024*1024)
		_, digest, err := s.command(0x13, words(uint32(r.Offset), uint32(r.Length), 0, 0), 0, timeout)
		if err != nil {
			return result, err
		}
		if !bytes.Equal(digest, expected[:]) {
			return result, fmt.Errorf("device MD5 mismatch at 0x%x", r.Offset)
		}
		md5Hex := hex.EncodeToString(digest)
		if log.sink != nil {
			log.emit(LogEvent{Stage: "verify", Level: "info", Code: "verify.md5_matched", Address: &r.Offset, Message: fmt.Sprintf("Device MD5 matched %s for %d bytes", md5Hex, r.Length)})
		}
		result.Digests = append(result.Digests, DeviceDigest{r.Region, md5Hex})
		verifiedBytes += r.Length
		notify("verify")
	}
	verified := time.Now()
	if opts.Readback {
		notify("readback")
		readPlan := plan
		result.ReadbackBauds = []int{plan.Baud}
		readBlock := min(4096, block)
		if s.watcher {
			readBlock = min(512, readBlock)
		}
		result.ReadbackBlocks = []int{readBlock}
		for _, r := range plan.Ranges {
			end := r.Offset + r.Length
			for offset := r.Offset; offset < end; offset += plan.RangeBytes {
				chunk := data[offset:min(offset+plan.RangeBytes, end)]
				for attempt := 0; ; attempt++ {
					err := s.compareReadback(offset, chunk, readBlock)
					if err == nil {
						break
					}
					if ctx.Err() != nil {
						return result, ctx.Err()
					}
					if attempt >= plan.MaxRetries {
						return result, fmt.Errorf("readback failed at 0x%x: %w", offset, err)
					}
					result.ReadbackRetries++
					log.emit(LogEvent{Stage: "readback", Level: "warn", Code: "readback.retry", Address: &offset, Message: err.Error()})
					if s.watcher && readBlock > 128 {
						// Limit the inbound UART burst before lowering the link rate.
						readBlock /= 2
						result.ReadbackBlocks = append(result.ReadbackBlocks, readBlock)
					} else if s.watcher && readPlan.Baud > 2000000 {
						readPlan.Baud = 2000000
					} else if s.watcher && readPlan.Baud > 115200 {
						readPlan.Baud = 115200
					}
					if result.ReadbackBauds[len(result.ReadbackBauds)-1] != readPlan.Baud {
						result.ReadbackBauds = append(result.ReadbackBauds, readPlan.Baud)
					}
					notify("readback-retry")
					if err := port.Close(); err != nil {
						return result, err
					}
					if err := pause(ctx, 200*time.Millisecond); err != nil {
						return result, err
					}
					if _, _, _, reconnectErr := connect(readPlan, &id); reconnectErr != nil {
						return result, fmt.Errorf("readback: %w; reconnect at %d: %w", err, readPlan.Baud, reconnectErr)
					}
				}
				result.ReadbackBytes += len(chunk)
				notify("readback")
			}
		}
		result.ReadbackMs = ms(time.Since(verified))
	}
	notify("reset")
	// Clear RTC_CNTL_FORCE_DOWNLOAD_BOOT before RTS reset, as in ESP32S3ROM.hard_reset.
	if err := s.setReg(0x6000812c, 0, 1); err != nil {
		return result, err
	}
	if err := s.signals([]signalStep{{false, true, 100 * time.Millisecond}, {false, false, 0}}); err != nil {
		return result, err
	}
	result.ConnectMs = ms(connected.Sub(start))
	result.WriteMs = ms(written.Sub(connected))
	result.VerifyMs = ms(verified.Sub(written))
	result.ElapsedMs = ms(time.Since(start))
	result.Status = "verified"
	return result, nil
}
