package main

import (
	"strings"
	"testing"
)

func TestParseAPIKey(t *testing.T) {
	cases := []struct{ name, conf, want string }{
		{"quoted", "port: 8317\napi-keys:\n  - \"sk-a\"\n\n# comment\nother: 1\n", "sk-a"},
		{"unquoted", "api-keys:\n  - sk-b\n  - sk-c\n", "sk-b"},
		{"single quotes and comment", "api-keys:\n  - 'sk-d' # main key\n", "sk-d"},
		{"column zero items", "api-keys:\n- sk-e\nport: 1\n", "sk-e"},
		{"comment inside block", "api-keys:\n  # rotated 2025-01\n  - sk-f\n", "sk-f"},
	}
	for _, c := range cases {
		got, err := parseAPIKey(strings.NewReader(c.conf))
		if err != nil || got != c.want {
			t.Errorf("%s: got %q, %v; want %q", c.name, got, err, c.want)
		}
	}
	for _, conf := range []string{"port: 8317\n", "api-keys:\nport: 1\n  - sk-x\n"} {
		if got, err := parseAPIKey(strings.NewReader(conf)); err == nil {
			t.Errorf("conf %q: got %q, want error", conf, got)
		}
	}
}
