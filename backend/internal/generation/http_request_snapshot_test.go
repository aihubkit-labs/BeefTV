package generation

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type requestSnapshotReceipt struct {
	capture        bool
	request        []byte
	responseProto  string
	responseStatus string
}

func (r *requestSnapshotReceipt) CaptureRequestBody(*http.Request) bool { return r.capture }
func (r *requestSnapshotReceipt) Observe(observation TransportObservation) {
	r.request = append([]byte(nil), observation.RequestBody...)
	r.responseProto, r.responseStatus = observation.ResponseProto, observation.ResponseStatus
}
func (*requestSnapshotReceipt) NotifyPoll(context.Context, string, error) {}
func (*requestSnapshotReceipt) SyncProgress(string, []byte)               {}

func TestDoBinarySnapshotsRequestBodyOnlyWhenReceiptOptsIn(t *testing.T) {
	for _, capture := range []bool{false, true} {
		t.Run(map[bool]string{false: "disabled", true: "enabled"}[capture], func(t *testing.T) {
			const body = `{"prompt":"keep the actual wire request"}`
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got, err := io.ReadAll(r.Body)
				if err != nil || string(got) != body {
					t.Errorf("wire request body changed: body=%q err=%v", got, err)
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"ok":true}`)
			}))
			defer server.Close()
			receipt := &requestSnapshotReceipt{capture: capture}
			req, err := http.NewRequestWithContext(WithRuntime(context.Background(), Runtime{Receipts: receipt}), http.MethodPost, server.URL, strings.NewReader(body))
			if err != nil {
				t.Fatal(err)
			}
			if _, _, err := DoBinary(req); err != nil {
				t.Fatal(err)
			}
			if capture && string(receipt.request) != body {
				t.Fatalf("captured request body=%q, want %q", receipt.request, body)
			}
			if !capture && len(receipt.request) != 0 {
				t.Fatalf("default receipt unexpectedly captured request body: %q", receipt.request)
			}
			if receipt.responseProto != "HTTP/1.1" || receipt.responseStatus != "200 OK" {
				t.Fatalf("response metadata missing: %s %s", receipt.responseProto, receipt.responseStatus)
			}
		})
	}
}
