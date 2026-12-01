//go:build unix

package main

import (
	"os"
	"os/signal"
	"syscall"
)

func listenForDrain(drain func()) {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGUSR2)
	go func() {
		for range signals {
			drain()
		}
	}()
}
