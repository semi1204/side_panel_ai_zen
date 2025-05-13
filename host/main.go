package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"sync"
)

const maxInbound = 64 << 20

type request struct {
	Type     string    `json:"type"` // "chat" | "cancel" | "tool_result"
	ID       string    `json:"id"`
	Model    string    `json:"model,omitempty"`
	Messages []message `json:"messages,omitempty"`
	Skill    string    `json:"skill,omitempty"`  // "browse": offer browser tools for this chat
	CallID   string    `json:"callId,omitempty"` // tool_result: the call it answers
	Result   string    `json:"result,omitempty"`
}

type event struct {
	Type    string          `json:"type"` // "delta" | "search" | "sources" | "tool" | "done" | "error"
	ID      string          `json:"id"`
	CallID  string          `json:"callId,omitempty"` // tool: a browser tool call for the extension to run
	Name    string          `json:"name,omitempty"`
	Args    json.RawMessage `json:"args,omitempty"`
	Text    string          `json:"text,omitempty"`
	Query   string          `json:"query,omitempty"`
	Results []searchResult  `json:"results,omitempty"`
	Error   string          `json:"error,omitempty"`
	Message string          `json:"message,omitempty"`
	Stopped bool            `json:"stopped,omitempty"`
}

func readMsg(r io.Reader) ([]byte, error) {
	var n uint32
	if err := binary.Read(r, binary.NativeEndian, &n); err != nil {
		return nil, err
	}
	if n > maxInbound {
		return nil, fmt.Errorf("message too large: %d bytes", n)
	}
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return b, err
}

func writeMsg(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	frame := binary.NativeEndian.AppendUint32(make([]byte, 0, 4+len(b)), uint32(len(b)))
	_, err = w.Write(append(frame, b...))
	return err
}

func serve(in io.Reader, out io.Writer) error {
	var mu sync.Mutex
	emit := func(e event) {
		mu.Lock()
		defer mu.Unlock()
		if err := writeMsg(out, e); err != nil {
			fmt.Fprintln(os.Stderr, "write:", err)
		}
	}
	stop := func() {} // cancels the running chat
	defer func() { stop() }()
	current := ""
	var results chan request // tool results for the running chat
	for {
		b, err := readMsg(in)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		var req request
		if err := json.Unmarshal(b, &req); err != nil {
			emit(event{Type: "error", Message: "bad request: " + err.Error()})
			continue
		}
		switch req.Type {
		case "chat":
			stop()
			ctx, cancel := context.WithCancel(context.Background())
			stop, current = cancel, req.ID
			var browse func(context.Context, toolCall) string
			if req.Skill == "browse" {
				results = make(chan request, 8)
				browse = browserCaller(req.ID, emit, results)
			}
			go runChat(ctx, req, emit, browse)
		case "cancel":
			if req.ID == current {
				stop()
			}
		case "tool_result":
			if req.ID == current && results != nil {
				select {
				case results <- req:
				default: // nobody is waiting; drop it
				}
			}
		default:
			emit(event{Type: "error", ID: req.ID, Message: "unknown request type: " + req.Type})
		}
	}
}

func main() {
	searchQ := flag.String("search", "", "run one web search and print the result as JSON")
	smoke := flag.String("smoke", "", "send one chat message to -model and print the reply")
	model := flag.String("model", "claude-3-7-sonnet-20250219", "model for -smoke")
	flag.Parse()

	switch {
	case *searchQ != "":
		res, err := runSearch(context.Background(), *searchQ)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		json.NewEncoder(os.Stdout).Encode(res)
	case *smoke != "":
		failed := false
		runChat(context.Background(), request{ID: "smoke", Model: *model, Messages: []message{{Role: "user", Content: *smoke}}}, func(e event) {
			switch e.Type {
			case "delta":
				fmt.Print(e.Text)
			case "search":
				fmt.Fprintf(os.Stderr, "[search] %s\n", e.Query)
			case "sources":
				fmt.Fprintf(os.Stderr, "[sources] %d results %s\n", len(e.Results), e.Error)
			case "error":
				fmt.Fprintln(os.Stderr, "error:", e.Message)
				failed = true
			}
		}, nil)
		fmt.Println()
		if failed {
			os.Exit(1)
		}
	default:
		if err := serve(os.Stdin, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
}
