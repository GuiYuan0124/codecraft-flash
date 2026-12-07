package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	flash "github.com/Seeed-Solution/codecraft-flash/go"
	"os"
	"os/signal"
	"path/filepath"
)

type reportedError struct{ error }

func logResult(result any, err error, enabled bool) (any, error) {
	if enabled && err != nil {
		return result, reportedError{err}
	}
	return result, err
}
func logListener(enabled bool) func(flash.LogEvent) {
	if !enabled {
		return nil
	}
	encoder := json.NewEncoder(os.Stderr)
	return func(e flash.LogEvent) { _ = encoder.Encode(e) }
}

func run(args []string) (any, error) {
	if len(args) == 0 {
		return nil, errors.New("usage: codecraft-flash targets | describe | block | plan | probe | flash | verify | config | arduino")
	}
	if args[0] == "arduino" {
		return arduinoCLI(args[1:])
	}
	if len(args) == 1 && args[0] == "targets" {
		return flash.Targets(), nil
	}
	if args[0] == "probe" {
		flags := flag.NewFlagSet("probe", flag.ContinueOnError)
		port := flags.String("port", "", "local serial port")
		target := flags.String("target", "", "expected target")
		if err := flags.Parse(args[1:]); err != nil {
			return nil, err
		}
		return flash.ProbeNative(context.Background(), *target, *port)
	}
	if args[0] == "config" {
		flags := flag.NewFlagSet("config", flag.ContinueOnError)
		port := flags.String("port", "", "confirmed application serial port")
		logs := flags.Bool("log", false, "emit structured SDK logs as JSON Lines on stderr")
		restart := flags.Bool("verify-reboot", false, "reset and read back persisted values")
		if err := flags.Parse(args[1:]); err != nil {
			return nil, err
		}
		if flags.NArg() != 2 || *port == "" {
			return nil, errors.New("usage: codecraft-flash config --port PORT [--verify-reboot] manifest.json values.json")
		}
		doc, err := os.ReadFile(flags.Arg(0))
		if err != nil {
			return nil, err
		}
		m, err := flash.ReadDeployment(doc)
		if err != nil {
			return nil, err
		}
		raw, err := os.ReadFile(flags.Arg(1))
		if err != nil {
			return nil, err
		}
		var values map[string]any
		if err = json.Unmarshal(raw, &values); err != nil {
			return nil, err
		}
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
		defer cancel()
		r, e := flash.ConfigureNative(ctx, m, values, flash.NativeOptions{Port: *port, OnLog: logListener(*logs)}, *restart)
		return logResult(r, e, *logs)
	}
	if args[0] == "flash" || args[0] == "verify" {
		opts := flag.NewFlagSet(args[0], flag.ContinueOnError)
		block := opts.Int("write-block-bytes", 0, "optional Rust write block override")
		logs := opts.Bool("log", false, "emit structured SDK logs as JSON Lines on stderr")
		verbose := opts.Bool("progress", false, "print overall percentage, stage bytes and retries to stderr")
		readback := opts.Bool("readback", false, "also compare every planned byte read from flash")
		port := opts.String("port", "", "confirmed local programming port")
		if err := opts.Parse(args[1:]); err != nil {
			return nil, err
		}
		if opts.NArg() != 2 || *port == "" {
			return nil, errors.New("usage: codecraft-flash flash --port PORT manifest.json firmware.bin")
		}
		raw, err := os.ReadFile(opts.Arg(0))
		if err != nil {
			return nil, err
		}
		m, err := flash.ReadDeployment(raw)
		if err != nil {
			return nil, err
		}
		image, err := os.Open(opts.Arg(1))
		if err != nil {
			return nil, err
		}
		defer image.Close()
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
		defer cancel()
		var progress func(flash.Progress)
		if *verbose {
			progress = func(p flash.Progress) {
				fmt.Fprintf(os.Stderr, "%s %d%% stageBytes=%d/%d writtenBytes=%d retries=%d\n", p.Stage, p.Percent, p.StageBytes, p.TotalBytes, p.CompletedBytes, p.Retries)
			}
		}
		r, e := flash.FlashNative(ctx, m, image, flash.NativeOptions{OnLog: logListener(*logs), Port: *port, WriteBlockBytes: *block, Readback: *readback, OnProgress: progress, VerifyOnly: args[0] == "verify"})
		return logResult(r, e, *logs)
	}
	opts := flag.NewFlagSet(args[0], flag.ContinueOnError)
	target := opts.String("target", "", "MCU Target ID")
	variant := opts.String("variant", "", "board variant")
	baud := opts.Int("baud", 0, "programming baud")
	sku := opts.String("sku", "", "Hub material SKU")
	if err := opts.Parse(args[1:]); err != nil {
		return nil, err
	}
	if opts.NArg() != 1 {
		return nil, errors.New("expected one image or manifest path")
	}
	path := opts.Arg(0)
	switch args[0] {
	case "plan":
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		m, err := flash.ReadDeployment(data)
		if err != nil {
			return nil, err
		}
		return flash.BuildPlan(m)
	case "describe", "block":
		if *target == "" {
			return nil, errors.New("specify --target; binary headers do not identify the board")
		}
		p, err := flash.LookupTarget(*target)
		if err != nil {
			return nil, err
		}
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		m, err := flash.DescribeTarget(p.ID, *variant, f, *baud)
		if err != nil || args[0] == "describe" {
			return m, err
		}
		if *sku == "" && len(p.SKUs) == 1 {
			*sku = p.SKUs[0]
		}
		return flash.DeploymentBlock(m, *sku, filepath.Base(path), "")
	default:
		return nil, errors.New("unknown command")
	}
}
func main() {
	result, err := run(os.Args[1:])
	if err == nil {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		err = enc.Encode(result)
	}
	if err != nil {
		var reported reportedError
		if !errors.As(err, &reported) {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(1)
	}
}
