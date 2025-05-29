package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestParseSSEFixtures(t *testing.T) {
	cases := []struct{ file, id, query string }{
		{"testdata/claude_tool.sse", "toolu_01GjvKq4tYoToJzo3zxo5Eib", "latest Go release golang"},
		{"testdata/gpt_tool.sse", "call_eMdZxAeammYLgch1ZNSPQ27O", "latest Go release golang official"},
	}
	for _, c := range cases {
		f, err := os.Open(c.file)
		if err != nil {
			t.Fatal(err)
		}
		_, calls, err := parseSSE(f, func(string) {})
		f.Close()
		if err != nil || len(calls) != 1 {
			t.Fatalf("%s: calls=%+v err=%v", c.file, calls, err)
		}
		var args struct{ Query string }
		if err := json.Unmarshal([]byte(calls[0].Function.Arguments), &args); err != nil {
			t.Fatalf("%s: args %q: %v", c.file, calls[0].Function.Arguments, err)
		}
		if calls[0].ID != c.id || calls[0].Function.Name != "web_search" || args.Query != c.query {
			t.Errorf("%s: got %+v query %q", c.file, calls[0], args.Query)
		}
	}
}

func TestParseSSETextAndKeepalive(t *testing.T) {
	stream := ": keepalive\n\n" +
		`data: {"choices":[{"delta":{"content":"Hel"}}]}` + "\n\n" +
		": keepalive\n\n" +
		`data: {"choices":[{"delta":{"content":"lo"}}]}` + "\n\n" +
		"data: [DONE]\n\n"
	var got []string
	text, calls, err := parseSSE(strings.NewReader(stream), func(s string) { got = append(got, s) })
	if err != nil || text != "Hello" || len(calls) != 0 || strings.Join(got, "|") != "Hel|lo" {
		t.Fatalf("text=%q calls=%v deltas=%v err=%v", text, calls, got, err)
	}
}

func TestParseSSEError(t *testing.T) {
	_, _, err := parseSSE(strings.NewReader(`data: {"error":{"message":"quota"}}`+"\n"), func(string) {})
	if err == nil || !strings.Contains(err.Error(), "quota") {
		t.Fatalf("got %v", err)
	}
}

func TestRunChatToolLoop(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(b))
		if len(bodies) == 1 {
			fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"web_search","arguments":"{\"query\":\"go\"}"}}]}}]}`+"\n\ndata: [DONE]\n\n")
			return
		}
		fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"Go 1.22"}}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	defer func(u string) { baseURL = u }(baseURL)
	defer func(f func() (string, error)) { keyFn = f }(keyFn)
	defer func(f func(context.Context, string) (searchResponse, error)) { searchFn = f }(searchFn)
	baseURL = srv.URL
	keyFn = func() (string, error) { return "k", nil }
	searchFn = func(_ context.Context, q string) (searchResponse, error) {
		return searchResponse{Results: []searchResult{{Title: "Go", URL: "https://go.dev", Snippet: "s"}}}, nil
	}

	var types []string
	runChat(context.Background(), request{ID: "r", Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, func(e event) {
		types = append(types, e.Type)
		if e.ID != "r" {
			t.Errorf("event id %q", e.ID)
		}
		if e.Type == "sources" && (len(e.Results) != 1 || e.Results[0].Snippet != "") {
			t.Errorf("sources %+v", e.Results)
		}
	}, nil)
	if got := strings.Join(types, ","); got != "search,sources,delta,done" {
		t.Fatalf("events %s", got)
	}
	if len(bodies) != 2 {
		t.Fatalf("%d requests", len(bodies))
	}
	if !strings.Contains(bodies[0], `"reasoning_effort":"high"`) {
		t.Errorf("first request lacks reasoning_effort: %s", bodies[0])
	}
	if strings.Contains(bodies[0], `"click"`) {
		t.Errorf("browser tools offered without /browse")
	}
	var second struct{ Messages []message }
	json.Unmarshal([]byte(bodies[1]), &second)
	last := second.Messages[len(second.Messages)-1]
	prev := second.Messages[len(second.Messages)-2]
	if last.Role != "tool" || last.ToolCallID != "call_0_0" || prev.ToolCalls[0].ID != "call_0_0" || prev.Content != nil {
		t.Fatalf("second request messages: %+v", second.Messages)
	}
	if !strings.Contains(last.Content.(string), "https://go.dev") {
		t.Errorf("tool content %q", last.Content)
	}
}

func TestRunChatProxyError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "bad key", http.StatusUnauthorized)
	}))
	defer srv.Close()
	defer func(u string) { baseURL = u }(baseURL)
	defer func(f func() (string, error)) { keyFn = f }(keyFn)
	baseURL = srv.URL
	keyFn = func() (string, error) { return "k", nil }

	var last event
	runChat(context.Background(), request{ID: "r", Model: "m"}, func(e event) { last = e }, nil)
	if last.Type != "error" || !strings.Contains(last.Message, "401") || !strings.Contains(last.Message, "api-keys") {
		t.Fatalf("got %+v", last)
	}
}

func TestServeBrowseToolRoundTrip(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(b))
		if len(bodies) == 1 {
			fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"click","arguments":"{\"ref\":3}"}}]}}]}`+"\n\ndata: [DONE]\n\n")
			return
		}
		fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"done"}}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	defer func(u string) { baseURL = u }(baseURL)
	defer func(f func() (string, error)) { keyFn = f }(keyFn)
	baseURL = srv.URL
	keyFn = func() (string, error) { return "k", nil }

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	go serve(inR, outW)
	next := func() event {
		b, err := readMsg(outR)
		if err != nil {
			t.Fatal(err)
		}
		var e event
		json.Unmarshal(b, &e)
		return e
	}
	writeMsg(inW, request{Type: "chat", ID: "b", Model: "m", Skill: "browse", Messages: []message{{Role: "user", Content: "click it"}}})
	e := next()
	if e.Type != "tool" || e.Name != "click" || e.CallID != "c1" || string(e.Args) != `{"ref":3}` {
		t.Fatalf("got %+v", e)
	}
	writeMsg(inW, request{Type: "tool_result", ID: "b", CallID: "c1", Result: "Clicked [3]"})
	if e := next(); e.Type != "delta" || e.Text != "done" {
		t.Fatalf("got %+v", e)
	}
	if e := next(); e.Type != "done" {
		t.Fatalf("got %+v", e)
	}
	inW.Close()
	if !strings.Contains(bodies[0], `"name":"click"`) || !strings.Contains(bodies[0], "operate their browser") {
		t.Errorf("first request lacks browser tools or prompt")
	}
	if !strings.Contains(bodies[1], `"tool_call_id":"c1"`) || !strings.Contains(bodies[1], "Clicked [3]") {
		t.Errorf("tool result not sent back: %s", bodies[1])
	}
}

func TestRunChatCapsBrowserActions(t *testing.T) {
	var calls []string
	for i := 0; i < 40; i++ {
		calls = append(calls, fmt.Sprintf(`{"index":%d,"id":"c%d","function":{"name":"click","arguments":"{\"ref\":1}"}}`, 2*i, i))
		calls = append(calls, fmt.Sprintf(`{"index":%d,"id":"s%d","function":{"name":"web_search","arguments":"{\"query\":\"q\"}"}}`, 2*i+1, i))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[`+strings.Join(calls, ",")+`]}}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	defer func(u string) { baseURL = u }(baseURL)
	defer func(f func() (string, error)) { keyFn = f }(keyFn)
	defer func(f func(context.Context, string) (searchResponse, error)) { searchFn = f }(searchFn)
	baseURL = srv.URL
	keyFn = func() (string, error) { return "k", nil }
	searches := 0
	searchFn = func(context.Context, string) (searchResponse, error) { searches++; return searchResponse{}, nil }

	clicks := 0
	var last event
	runChat(context.Background(), request{ID: "r", Model: "m"}, func(e event) { last = e },
		func(context.Context, toolCall) string { clicks++; return "ok" })
	if clicks != maxBrowseActions || searches != maxBrowseActions {
		t.Errorf("ran %d clicks and %d searches, want %d clicks (searches run between them)", clicks, searches, maxBrowseActions)
	}
	if last.Type != "error" || !strings.Contains(last.Message, "30 browser actions") {
		t.Fatalf("last event %+v", last)
	}
}

func TestRunChatCapsSearches(t *testing.T) {
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		var body struct{ Messages []message }
		json.NewDecoder(r.Body).Decode(&body)
		last, _ := body.Messages[len(body.Messages)-1].Content.(string)
		if strings.Contains(last, "Search limit reached") {
			fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"answer"}}]}`+"\n\ndata: [DONE]\n\n")
			return
		}
		fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[`+
			`{"index":0,"function":{"name":"web_search","arguments":"{\"query\":\"a\"}"}},`+
			`{"index":1,"function":{"name":"web_search","arguments":"{\"query\":\"b\"}"}}]}}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	defer func(u string) { baseURL = u }(baseURL)
	defer func(f func() (string, error)) { keyFn = f }(keyFn)
	defer func(f func(context.Context, string) (searchResponse, error)) { searchFn = f }(searchFn)
	baseURL = srv.URL
	keyFn = func() (string, error) { return "k", nil }
	searches := 0
	searchFn = func(context.Context, string) (searchResponse, error) { searches++; return searchResponse{}, nil }

	var text string
	var last event
	runChat(context.Background(), request{ID: "r", Model: "m"}, func(e event) {
		last = e
		if e.Type == "delta" {
			text += e.Text
		}
	}, nil)
	if searches != maxSearches || requests <= 5 {
		t.Errorf("ran %d searches over %d requests, want %d searches over more than 5", searches, requests, maxSearches)
	}
	if last.Type != "done" || !strings.HasSuffix(text, "answer") {
		t.Fatalf("last event %+v, text %q", last, text)
	}
}
