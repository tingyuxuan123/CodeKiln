package main

import "testing"

func TestBrowserOriginAcceptsOnlyTheCodeKilnExtension(t *testing.T) {
	cases := []struct {
		name string
		args []string
		ok   bool
	}{
		{"exact", []string{"codekiln-browser-host", ExtensionOrigin}, true},
		{"windows parent window", []string{"codekiln-browser-host.exe", ExtensionOrigin, "--parent-window=12345"}, true},
		{"missing origin", []string{"codekiln-browser-host"}, false},
		{"empty origin", []string{"codekiln-browser-host", ""}, false},
		{"missing trailing slash", []string{"codekiln-browser-host", ExtensionOrigin[:len(ExtensionOrigin)-1]}, false},
		{"trailing path", []string{"codekiln-browser-host", ExtensionOrigin + "extra"}, false},
		{"other extension", []string{"codekiln-browser-host", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"}, false},
		{"uppercase id", []string{"codekiln-browser-host", "chrome-extension://LLMEHOINHAOIFLPHODHNNMNHMNPONNEI/"}, false},
		{"plain chrome", []string{"codekiln-browser-host", "chrome://extensions/"}, false},
		{"origin in wrong position", []string{"codekiln-browser-host", "--parent-window=1", ExtensionOrigin}, false},
		{"unknown extra argument", []string{"codekiln-browser-host", ExtensionOrigin, "--user-data-dir=/tmp"}, false},
		{"malformed parent window", []string{"codekiln-browser-host", ExtensionOrigin, "--parent-window=abc"}, false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			_, err := browserOrigin(test.args)
			if test.ok && err != nil {
				t.Fatalf("browserOrigin(%q) = %v", test.args, err)
			}
			if !test.ok && err == nil {
				t.Fatalf("browserOrigin(%q) accepted", test.args)
			}
		})
	}
}
