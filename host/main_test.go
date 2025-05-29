package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"strings"
	"testing"
)

func TestFrameRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	in := event{Type: "delta", ID: "1", Text: "안녕 hi"}
	if err := writeMsg(&buf, in); err != nil {
		t.Fatal(err)
	}
	b, err := readMsg(&buf)
	if err != nil {
		t.Fatal(err)
	}
	var out event
	if err := json.Unmarshal(b, &out); err != nil || out.Type != in.Type || out.ID != in.ID || out.Text != in.Text {
		t.Fatalf("got %+v, %v", out, err)
	}
}

func TestReadMsgRejectsOversized(t *testing.T) {
	var buf bytes.Buffer
	binary.Write(&buf, binary.NativeEndian, uint32(maxInbound+1))
	if _, err := readMsg(&buf); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("got %v, want too-large error", err)
	}
}

func TestServeExitsOnEOF(t *testing.T) {
	if err := serve(strings.NewReader(""), &bytes.Buffer{}); err != nil {
		t.Fatalf("got %v, want nil", err)
	}
}

func TestServeRejectsUnknownType(t *testing.T) {
	var in, out bytes.Buffer
	writeMsg(&in, map[string]string{"type": "nope", "id": "x"})
	if err := serve(&in, &out); err != nil {
		t.Fatal(err)
	}
	b, _ := readMsg(&out)
	var e event
	json.Unmarshal(b, &e)
	if e.Type != "error" || e.ID != "x" {
		t.Fatalf("got %+v", e)
	}
}
