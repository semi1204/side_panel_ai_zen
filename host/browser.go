package main

import (
	"context"
	"encoding/json"
	"time"
)

const browserTimeout = 60 * time.Second

func browserCaller(id string, emit func(event), results <-chan request) func(context.Context, toolCall) string {
	return func(ctx context.Context, c toolCall) string {
		args := c.Function.Arguments
		if args == "" {
			args = "{}"
		}
		if !json.Valid([]byte(args)) {
			return "Invalid arguments: not JSON"
		}
		emit(event{Type: "tool", ID: id, CallID: c.ID, Name: c.Function.Name, Args: json.RawMessage(args)})
		timeout := time.After(browserTimeout)
		for {
			select {
			case r := <-results:
				if r.CallID == c.ID {
					return r.Result
				}
			case <-timeout:
				return "The browser did not answer within 60s."
			case <-ctx.Done():
				return "Stopped by the user."
			}
		}
	}
}
