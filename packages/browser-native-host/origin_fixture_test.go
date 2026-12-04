//go:build testfixture

package main

import "testing"

func TestTestFixtureOriginOverride(t *testing.T) {
	t.Setenv("CODEKILN_BROWSER_HOST_TEST_ORIGIN", "chrome-extension://testfixture/")
	if _, err := browserOrigin([]string{"host", "chrome-extension://testfixture/"}); err != nil {
		t.Fatalf("fixture origin rejected: %v", err)
	}
	if _, err := browserOrigin([]string{"host", ExtensionOrigin}); err == nil {
		t.Fatal("fixture build accepted the production origin without an override match")
	}
}
