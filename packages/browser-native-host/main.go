// codekiln-browser-host is Chrome's native messaging host for CodeKiln.
//
// Chrome starts it for the bundled extension. It relays length-prefixed JSON
// over stdio to the desktop endpoint in
// <UserConfigDir>/CodeKiln/BrowserBridge/endpoint.json, keeping the browser
// port open while the desktop is away. See internal/host for the Windows
// challenge-response and the no-replay connection lifecycle.
package main

import (
	"context"
	"fmt"
	"os"
	"runtime"

	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/endpoint"
	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/host"
	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/transport"
)

func main() {
	if _, err := browserOrigin(os.Args); err != nil {
		fmt.Fprintln(os.Stderr, "codekiln-browser-host:", err)
		os.Exit(1)
	}
	kind, err := endpoint.KindForOS(runtime.GOOS)
	if err != nil {
		fmt.Fprintln(os.Stderr, "codekiln-browser-host:", err)
		os.Exit(1)
	}
	path, err := endpoint.DefaultPath()
	if err != nil {
		fmt.Fprintln(os.Stderr, "codekiln-browser-host:", err)
		os.Exit(1)
	}
	err = host.Run(context.Background(), os.Stdin, os.Stdout, host.Options{
		Kind: kind,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Load(path, kind)
		},
		Dial: transport.Dial,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "codekiln-browser-host:", err)
		os.Exit(1)
	}
}
