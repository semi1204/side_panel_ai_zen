package main

import (
	"bufio"
	"errors"
	"io"
	"os"
	"strings"
)

const confPath = "/opt/homebrew/etc/cliproxyapi.conf"

var baseURL = "http://127.0.0.1:8317/v1"

func apiKey() (string, error) {
	f, err := os.Open(confPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	return parseAPIKey(f)
}

func parseAPIKey(r io.Reader) (string, error) {
	sc := bufio.NewScanner(r)
	in := false
	for sc.Scan() {
		line := sc.Text()
		if !in {
			in = strings.HasPrefix(line, "api-keys:")
			continue
		}
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		if !strings.HasPrefix(t, "-") {
			break // next top-level key
		}
		v := strings.TrimSpace(strings.TrimPrefix(t, "-"))
		if i := strings.Index(v, " #"); i >= 0 {
			v = strings.TrimSpace(v[:i])
		}
		if v = strings.Trim(v, `"'`); v != "" {
			return v, nil
		}
	}
	if err := sc.Err(); err != nil {
		return "", err
	}
	return "", errors.New("no api-keys entry in " + confPath)
}
