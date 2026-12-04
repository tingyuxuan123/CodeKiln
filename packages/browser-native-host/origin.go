package main

import (
	"errors"
	"regexp"
)

// ExtensionOrigin is CodeKiln's fixed unpacked-extension ID. Chrome starts
// this host with the calling origin as argv[1]; anything else is refused.
const ExtensionOrigin = "chrome-extension://llmehoinhaoiflphodhnnmhnmnponnei/"

var parentWindowArgument = regexp.MustCompile(`^--parent-window=[0-9]+$`)

func browserOrigin(args []string) (string, error) {
	expected := expectedOrigin()
	if expected == "" {
		return "", errors.New("no accepted extension origin")
	}
	if len(args) < 2 || args[1] != expected {
		return "", errors.New("unexpected extension origin")
	}
	for _, argument := range args[2:] {
		// Windows Chrome may pass the native window handle as a second
		// argument. Nothing else is part of the native messaging contract.
		if !parentWindowArgument.MatchString(argument) {
			return "", errors.New("unexpected argument")
		}
	}
	return expected, nil
}
