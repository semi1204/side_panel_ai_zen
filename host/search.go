package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	nodePath     = "/opt/homebrew/bin/node"
	jitiRegister = "/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/node_modules/jiti/lib/jiti-register.mjs"
)

type searchResult struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Snippet string `json:"snippet,omitempty"`
}

type searchResponse struct {
	Answer  string         `json:"answer"`
	Results []searchResult `json:"results"`
}

var searchFn = runSearch

func runSearch(ctx context.Context, query string) (searchResponse, error) {
	var res searchResponse
	if _, err := os.Stat(jitiRegister); err != nil {
		return res, fmt.Errorf("pi's jiti loader not found (was pi upgraded?): %w", err)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return res, err
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, nodePath, "--import", jitiRegister, runnerPath(), query)
	cmd.Env = []string{"HOME=" + home, "PATH=/opt/homebrew/bin:/usr/bin:/bin", "JITI_FS_CACHE=false"}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if len(msg) > 300 {
			msg = "…" + msg[len(msg)-300:]
		}
		return res, fmt.Errorf("search: %v: %s", err, msg)
	}
	if err := json.Unmarshal(out, &res); err != nil {
		return res, fmt.Errorf("search: bad output: %w", err)
	}
	return res, nil
}

func runnerPath() string {
	if exe, err := os.Executable(); err == nil {
		if exe, err = filepath.EvalSymlinks(exe); err == nil {
			p := filepath.Join(filepath.Dir(exe), "search.mjs")
			if _, err := os.Stat(p); err == nil {
				return p
			}
		}
	}
	return "search.mjs"
}
