package endpoint

import (
	"path/filepath"
	"strings"
	"testing"
)

const validProof = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"

func TestParseUnixDescriptor(t *testing.T) {
	got, err := Parse([]byte(`{"socket":"/private/run/codekiln/bridge.sock"}`), KindUnix)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if got.Kind != KindUnix || got.Socket != "/private/run/codekiln/bridge.sock" {
		t.Fatalf("descriptor = %+v", got)
	}
}

func TestParseWindowsDescriptor(t *testing.T) {
	got, err := Parse([]byte(`{"port":45871,"proof":"`+validProof+`"}`), KindWindows)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if got.Kind != KindWindows || got.Port != 45871 || got.Proof != validProof {
		t.Fatalf("descriptor = %+v", got)
	}
}

func TestParseRejectsWrongShapeForPlatform(t *testing.T) {
	cases := []struct {
		name string
		data string
		kind Kind
	}{
		{"unix port", `{"port":45871,"proof":"x"}`, KindUnix},
		{"windows socket", `{"socket":"/tmp/bridge.sock"}`, KindWindows},
		{"unix both", `{"socket":"/tmp/bridge.sock","port":1,"proof":"x"}`, KindUnix},
		{"windows both", `{"socket":"/tmp/bridge.sock","port":1,"proof":"x"}`, KindWindows},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if _, err := Parse([]byte(test.data), test.kind); err == nil {
				t.Fatal("Parse accepted a descriptor of the wrong platform shape")
			}
		})
	}
}

func TestParseRejectsMalformedDescriptors(t *testing.T) {
	cases := []struct {
		name string
		data string
		kind Kind
	}{
		{"empty", ``, KindUnix},
		{"not object", `[]`, KindUnix},
		{"null", `null`, KindUnix},
		{"unknown field", `{"socket":"/tmp/bridge.sock","extra":1}`, KindUnix},
		{"case variant", `{"Socket":"/tmp/bridge.sock"}`, KindUnix},
		{"trailing data", `{"socket":"/tmp/bridge.sock"}{}`, KindUnix},
		{"socket null", `{"socket":null}`, KindUnix},
		{"socket number", `{"socket":1}`, KindUnix},
		{"socket empty", `{"socket":""}`, KindUnix},
		{"relative socket", `{"socket":"bridge.sock"}`, KindUnix},
		{"unclean socket", `{"socket":"/tmp/../tmp/bridge.sock"}`, KindUnix},
		{"socket control", `{"socket":"/tmp/bridge\n.sock"}`, KindUnix},
		{"port missing", `{"proof":"x"}`, KindWindows},
		{"proof missing", `{"port":1}`, KindWindows},
		{"port zero", `{"port":0,"proof":"` + validProof + `"}`, KindWindows},
		{"port too large", `{"port":65536,"proof":"` + validProof + `"}`, KindWindows},
		{"port float", `{"port":1.5,"proof":"` + validProof + `"}`, KindWindows},
		{"port string", `{"port":"1","proof":"` + validProof + `"}`, KindWindows},
		{"proof empty", `{"port":1,"proof":""}`, KindWindows},
		{"proof control", `{"port":1,"proof":"` + validProof[:62] + `\n"}`, KindWindows},
		{"proof uppercase", `{"port":1,"proof":"` + strings.ToUpper(validProof) + `"}`, KindWindows},
		{"proof short", `{"port":1,"proof":"` + validProof[:62] + `"}`, KindWindows},
		{"proof long", `{"port":1,"proof":"` + validProof + `00"}`, KindWindows},
		{"proof not hex", `{"port":1,"proof":"` + strings.Repeat("g", 64) + `"}`, KindWindows},
		{"too large", `{"socket":"/tmp/` + strings.Repeat("a", 4096) + `.sock"}`, KindUnix},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if _, err := Parse([]byte(test.data), test.kind); err == nil {
				t.Fatalf("Parse accepted %s", test.data)
			}
		})
	}
}

func TestParseRejectsSocketPathLongerThanTheOSLimit(t *testing.T) {
	data := []byte(`{"socket":"/tmp/` + strings.Repeat("a", 200) + `.sock"}`)
	if _, err := Parse(data, KindUnix); err == nil {
		t.Fatal("Parse accepted a socket path that cannot fit in sockaddr_un")
	}
}

func TestKindForOS(t *testing.T) {
	for _, goos := range []string{"darwin", "linux"} {
		if kind, err := KindForOS(goos); err != nil || kind != KindUnix {
			t.Fatalf("KindForOS(%q) = %v, %v", goos, kind, err)
		}
	}
	if kind, err := KindForOS("windows"); err != nil || kind != KindWindows {
		t.Fatalf("KindForOS(windows) = %v, %v", kind, err)
	}
	if _, err := KindForOS("plan9"); err == nil {
		t.Fatal("KindForOS accepted an unsupported platform")
	}
}

func TestDefaultPathUsesUserConfigDir(t *testing.T) {
	path, err := DefaultPath()
	if err != nil {
		t.Fatalf("DefaultPath: %v", err)
	}
	if !filepath.IsAbs(path) {
		t.Fatalf("DefaultPath = %q, want absolute", path)
	}
	if !strings.HasSuffix(filepath.ToSlash(path), "/CodeKiln/BrowserBridge/endpoint.json") {
		t.Fatalf("DefaultPath = %q", path)
	}
}
