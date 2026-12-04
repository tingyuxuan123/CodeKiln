//go:build testfixture

package main

import "os"

// Test fixture builds may point the host at a fake extension origin. Release
// binaries are built without the testfixture tag and always require
// ExtensionOrigin.
func expectedOrigin() string {
	if origin := os.Getenv("CODEKILN_BROWSER_HOST_TEST_ORIGIN"); origin != "" {
		return origin
	}
	return ExtensionOrigin
}
