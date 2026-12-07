package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	flash "github.com/Seeed-Solution/codecraft-flash/go"
	"os"
	"os/signal"
)

func arduinoCLI(args []string) (any, error) {
	if len(args) == 0 || (args[0] != "flash" && args[0] != "inspect") {
		return nil, errors.New("usage: codecraft-flash arduino inspect|flash --target TARGET [--port PORT] application.bin|application.hex")
	}
	flags := flag.NewFlagSet("arduino "+args[0], flag.ContinueOnError)
	board := flags.String("target", "", "arduino/wio-terminal or arduino/grove-beginner-kit")
	port := flags.String("port", "", "confirmed programming or Wio application port")
	logs := flags.Bool("log", false, "emit structured log events")
	progress := flags.Bool("progress", false, "print acknowledged progress")
	if err := flags.Parse(args[1:]); err != nil {
		return nil, err
	}
	if flags.NArg() != 1 || *board == "" || (args[0] == "flash" && *port == "") {
		return nil, errors.New("specify target, image, and a confirmed port for flashing")
	}
	f, err := os.Open(flags.Arg(0))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	if args[0] == "inspect" {
		return flash.InspectArduino(ctx, flash.ArduinoTarget(*board), f)
	}
	opts := flash.ArduinoOptions{Port: *port, OnLog: logListener(*logs)}
	if *progress {
		opts.OnProgress = func(p flash.Progress) {
			fmt.Fprintf(os.Stderr, "%s %d%% %d/%d\n", p.Stage, p.Percent, p.StageBytes, p.TotalBytes)
		}
	}
	r, e := flash.FlashArduino(ctx, flash.ArduinoTarget(*board), f, opts)
	return logResult(r, e, *logs)
}
