//go:build !unix

package main

// These platforms use the control plane's regular shutdown path.
func listenForDrain(_ func()) {}
