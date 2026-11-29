package aihubkit

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/generation"
)

func TestDiagnosticDetailReturnsCompleteMessageFromCurrentAccount(t *testing.T) {
	first, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer first.close()
	second, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer second.close()
	req, _ := http.NewRequest("POST", "https://api.example/v1/generate", nil)
	req.Header.Set("Authorization", "Bearer fixture-key")
	first.record(req, []byte(`{"prompt":"full request"}`), []byte(`{"error":"full response"}`), 422, http.Header{"X-Request-Id": {"fixture-id"}}, time.Now(), nil)
	for _, test := range []struct {
		name   string
		store  *apiDiagnosticStore
		path   string
		status int
	}{
		{"detail", first, "diagnostics/1", 200},
		{"other account", second, "diagnostics/1", 404},
		{"expired", first, "diagnostics/999", 404},
		{"zero", first, "diagnostics/0", 400},
		{"invalid", first, "diagnostics/not-an-id", 400},
	} {
		t.Run(test.name, func(t *testing.T) {
			h := &Host{account: &account{apiLogs: test.store}}
			w := httptest.NewRecorder()
			h.accountAction(w, httptest.NewRequest("GET", "/"+test.path, nil), test.path)
			if w.Code != test.status {
				t.Fatalf("status=%d, want=%d", w.Code, test.status)
			}
			if test.status == 200 {
				for _, want := range []string{"full request", "full response", "fixture-key", "fixture-id", `"response_status":422`} {
					if !strings.Contains(w.Body.String(), want) {
						t.Fatalf("detail missing %q", want)
					}
				}
			} else if strings.Contains(w.Body.String(), "full request") {
				t.Fatal("another account received the message")
			}
		})
	}
}

func TestDiagnosticRetentionPersistsPrunesAndKeepsAccountsIndependent(t *testing.T) {
	dir := t.TempDir()
	store, err := openAPIDiagnosticStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { store.close() }()
	if store.settings().Retention != 500 {
		t.Fatal("unexpected initial retention")
	}
	if err := store.setRetention(600); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 510; i++ {
		store.append(apiDiagnostic{Method: "POST", URL: "https://api.example/fixture", CreatedAt: time.Now()})
	}
	entries, err := store.all()
	if err != nil || len(entries) != 510 {
		t.Fatalf("custom retention count=%d err=%v", len(entries), err)
	}
	if err := store.db.Exec("CREATE TRIGGER block_prune BEFORE DELETE ON api_diagnostics BEGIN SELECT RAISE(ABORT, 'fixture prune failure'); END").Error; err != nil {
		t.Fatal(err)
	}
	if err := store.setRetention(100); err == nil {
		t.Fatal("failed prune was accepted")
	}
	var preference apiDiagnosticPreference
	if err := store.db.First(&preference, 1).Error; err != nil || preference.Retention != 600 || store.settings().Retention != 600 {
		t.Fatal("failed save changed retention", err)
	}
	if err := store.db.Exec("DROP TRIGGER block_prune").Error; err != nil {
		t.Fatal(err)
	}
	if err := store.setRetention(100); err != nil {
		t.Fatal(err)
	}
	entries, err = store.all()
	if err != nil || len(entries) != 100 || entries[0].ID != 510 || entries[99].ID != 411 {
		t.Fatal("did not keep newest 100 messages", err)
	}
	for _, limit := range []int{0, -1} {
		if err := store.setRetention(limit); err == nil || store.settings().Retention != 100 {
			t.Fatalf("invalid retention %d was accepted", limit)
		}
	}
	store.close()
	store, err = openAPIDiagnosticStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if store.settings().Retention != 100 {
		t.Fatal("retention did not survive reopening")
	}
	summaries, err := store.summaries(nil)
	if err != nil || len(summaries) != 100 {
		t.Fatal("summary retention differs", err)
	}
	other, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer other.close()
	if other.settings().Retention != 500 {
		t.Fatal("retention leaked to another account")
	}
}

func TestDiagnosticRetentionEndpointRejectsInvalidWrites(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	h := &Host{account: &account{apiLogs: store}}
	for _, input := range []string{`{}`, `{"retention":0}`, `{"retention":-1}`, `{"retention":100.5}`, `{"retention":"500"}`} {
		w := httptest.NewRecorder()
		h.accountAction(w, httptest.NewRequest("PUT", "/diagnostics/settings", strings.NewReader(input)), "diagnostics/settings")
		if w.Code != 400 || store.settings().Retention != 500 {
			t.Fatalf("invalid settings write was accepted: %s", input)
		}
	}
	for _, input := range []string{`{"retention":1}`, `{"retention":10}`, `{"retention":50000}`} {
		w := httptest.NewRecorder()
		h.accountAction(w, httptest.NewRequest("PUT", "/diagnostics/settings", strings.NewReader(input)), "diagnostics/settings")
		if w.Code != 200 {
			t.Fatalf("valid settings write failed: %s", input)
		}
	}
	if store.settings().Retention != 50000 {
		t.Fatal("retention above previous maximum was not saved")
	}
}

func TestDiagnosticBodyKeepsBusinessFieldsAndOmitsBase64Payload(t *testing.T) {
	file := strings.Repeat("x", 6000)
	encoded := base64.StdEncoding.EncodeToString([]byte(file))
	input := `{"prompt":"keep this prompt","filename":"scene.png","image":"data:image/png;base64,` + encoded + `"}`
	got := diagnosticBody([]byte(input))
	if !strings.Contains(got, "keep this prompt") || !strings.Contains(got, "scene.png") {
		t.Fatalf("business data was removed: %s", got)
	}
	if strings.Contains(got, encoded) || !strings.Contains(got, "6000 字节") || !strings.Contains(got, "SHA-256") {
		t.Fatalf("file content was not replaced by a useful summary: %s", got)
	}
}

func TestDiagnosticBodyPreservesWhitespaceKeyOrderAndLargeNumbers(t *testing.T) {
	const raw = "{\n  \"id\": 9007199254740993,\n  \"amount\": 1.2300,\n  \"prompt\": \"text\"\n}\n"
	if got := diagnosticBody([]byte(raw)); got != raw {
		t.Fatalf("body changed: %q", got)
	}
	encoded := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("x", 6000)))
	got := diagnosticBody([]byte(`{"id":9007199254740993,"image":"` + encoded + `"}`))
	if !strings.Contains(got, `"id":9007199254740993`) || strings.Contains(got, encoded) {
		t.Fatal("file omission changed a business number")
	}
}

func TestDiagnosticRecordsHTTPStartLineMetadata(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	client := &client{apiDiagnosticCapture: &apiDiagnosticCapture{store: store}}
	req, _ := http.NewRequest("POST", "https://api.example/v1/videos?mode=fast", strings.NewReader("request body"))
	req.Host = "override.example"
	client.recordAPI(req, []byte("request body"), []byte("response body"), &http.Response{Proto: "HTTP/2.0", Status: "202 Accepted", StatusCode: 202, Header: http.Header{"Content-Type": {"application/json"}}}, time.Now(), nil)
	entries, err := store.all()
	if err != nil || len(entries) != 1 {
		t.Fatal("missing recorded message", err)
	}
	entry := entries[0]
	if entry.RequestProto != "HTTP/2.0" || entry.ResponseProto != "HTTP/2.0" || entry.ResponseStatusLine != "202 Accepted" || entry.RequestTarget != "/v1/videos?mode=fast" || entry.RequestHost != "override.example" || entry.RequestContentLength == nil || *entry.RequestContentLength != 12 {
		t.Fatalf("HTTP metadata differs: %+v", entry)
	}
}

func TestAccountTransportObserverFiltersByPlatformAPIOrigin(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	account := &account{client: &client{origin: "https://api.example", apiDiagnosticCapture: &apiDiagnosticCapture{store: store}}}
	apiURL, _ := url.Parse("https://api.example/v1/videos")
	otherURL, _ := url.Parse("https://models.example/v1/videos")
	request := &http.Request{Method: http.MethodPost, URL: apiURL, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: http.NoBody}
	account.observeTransport(generation.TransportObservation{
		Request: request, RequestBody: []byte(`{"prompt":"platform prompt"}`),
		Headers: http.Header{"Content-Type": []string{"application/json"}}, Body: []byte(`{"id":"task-1"}`),
		HTTPStatus: 200, StartedAt: time.Now(),
	})
	request.URL = otherURL
	account.observeTransport(generation.TransportObservation{Request: request, RequestBody: []byte(`{"prompt":"unrelated"}`), StartedAt: time.Now()})
	entries, err := store.all()
	if err != nil || len(entries) != 1 {
		t.Fatalf("observer retained %d requests, err=%v", len(entries), err)
	}
	if entries[0].RequestBody != `{"prompt":"platform prompt"}` || entries[0].ResponseBody != `{"id":"task-1"}` {
		t.Fatalf("platform request/response was not retained: %+v", entries[0])
	}
}

func TestAccountTransportObserverOmitsBinaryResponseBytes(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	account := &account{client: &client{origin: "https://api.example", apiDiagnosticCapture: &apiDiagnosticCapture{store: store}}}
	request, _ := http.NewRequest(http.MethodGet, "https://api.example/v1/videos/task/content", nil)
	file := []byte("video bytes")
	account.observeTransport(generation.TransportObservation{
		Request: request, Headers: http.Header{"Content-Type": []string{"video/mp4"}},
		Body: file, HTTPStatus: 200, StartedAt: time.Now(),
	})
	entries, err := store.all()
	if err != nil || len(entries) != 1 || strings.Contains(entries[0].ResponseBody, string(file)) || !strings.Contains(entries[0].ResponseBody, "二进制响应已省略") || entries[0].ResponseBodyBytes != int64(len(file)) {
		t.Fatalf("binary response was not replaced by metadata: entries=%+v err=%v", entries, err)
	}
}

func TestDiagnosticBodyOmitsLargeRawBase64(t *testing.T) {
	encoded := base64.RawStdEncoding.EncodeToString([]byte(strings.Repeat("b", 4096)))
	got := diagnosticBody([]byte(encoded))
	if strings.Contains(got, encoded) || !strings.Contains(got, "4096 字节") {
		t.Fatalf("raw Base64 payload was not omitted: %s", got)
	}
}

func TestDiagnosticStorePersistsRequestAndResponse(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	u, _ := url.Parse("https://api.example/v1/example")
	req, _ := http.NewRequest(http.MethodPost, u.String(), nil)
	req.Header.Set("X-Debug", "visible-value")
	started := time.Now().Add(-25 * time.Millisecond)
	store.record(req, []byte(`{"prompt":"user prompt"}`), []byte(`{"message":"upstream response"}`), 422, http.Header{"Content-Type": []string{"application/json"}}, started, nil)
	entries, err := store.all()
	if err != nil || len(entries) != 1 {
		t.Fatalf("read diagnostic entries: len=%d err=%v", len(entries), err)
	}
	entry := entries[0]
	for _, want := range []string{"user prompt", "visible-value", "upstream response"} {
		if !strings.Contains(entry.RequestBody+entry.RequestHeaders+entry.ResponseBody, want) {
			t.Fatalf("diagnostic entry does not contain %q: %+v", want, entry)
		}
	}
	if entry.ResponseStatus != 422 || entry.DurationMS < 0 {
		t.Fatalf("request metadata was not retained: %+v", entry)
	}
}
