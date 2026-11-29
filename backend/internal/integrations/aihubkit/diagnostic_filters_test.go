package aihubkit

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"
)

func TestDiagnosticFiltersUseRecordedMetadataAndMatchExports(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	store.append(apiDiagnostic{Method: "POST", URL: "https://api.example/v1/videos", RequestHeaders: `{"Authorization":["Bearer video-fixture"]}`, RequestBody: `{"group":"wrong","model":"Seedance-2","prompt":"full request"}`})
	store.append(apiDiagnostic{Method: "POST", URL: "https://api.example/v1/images?model=GPT-Image", RequestHeaders: `{"Authorization":["Bearer image-fixture"]}`, RequestBody: "not JSON"})
	store.append(apiDiagnostic{Method: "GET", URL: "https://api.example/api/user/self"})
	a := &account{apiLogs: store, keys: map[string]string{"video_官key": "video-fixture", "image": "image-fixture"}}
	h := &Host{account: a}
	w := httptest.NewRecorder()
	h.accountAction(w, httptest.NewRequest("GET", "/diagnostics", nil), "diagnostics")
	var response struct {
		Data []apiDiagnosticSummary `json:"data"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || len(response.Data) != 3 {
		t.Fatalf("summary failed: %s", w.Body.String())
	}
	if response.Data[0].Group != "" || response.Data[0].Model != "" || response.Data[1].Group != "image" || response.Data[1].Model != "GPT-Image" || response.Data[2].Group != "video_官key" || response.Data[2].Model != "Seedance-2" {
		t.Fatalf("wrong filter metadata: %+v", response.Data)
	}
	var listFields map[string]json.RawMessage
	var raw struct {
		Data []map[string]json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &raw)
	listFields = raw.Data[2]
	if listFields["request_headers"] != nil || listFields["request_body"] != nil {
		t.Fatal("summary included full messages")
	}
	for _, test := range []struct {
		query string
		id    uint
		count int
	}{
		{"?group=video_%E5%AE%98key&model=Seedance-2", 1, 1},
		{"?model=GPT-Image", 2, 1},
		{"?group=&model=", 3, 1},
		{"?group=image&model=Seedance-2", 0, 0},
		{"", 0, 3},
	} {
		w := httptest.NewRecorder()
		h.accountAction(w, httptest.NewRequest("GET", "/diagnostics/export"+test.query, nil), "diagnostics/export")
		var exported struct {
			Entries []apiDiagnostic `json:"entries"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &exported) != nil || len(exported.Entries) != test.count {
			t.Fatalf("export %s differs: %s", test.query, w.Body.String())
		}
		if test.id != 0 && exported.Entries[0].ID != test.id {
			t.Fatalf("export %s selected another record", test.query)
		}
		if test.id == 1 && (exported.Entries[0].Group != "video_官key" || exported.Entries[0].Model != "Seedance-2") {
			t.Fatal("export omitted group or model")
		}
	}
	w = httptest.NewRecorder()
	h.accountAction(w, httptest.NewRequest("GET", "/diagnostics/1", nil), "diagnostics/1")
	var detail struct {
		Data apiDiagnostic `json:"data"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Data.Group != "video_官key" || detail.Data.Model != "Seedance-2" {
		t.Fatalf("detail metadata differs: %s", w.Body.String())
	}
}

func TestDiagnosticExportTimeRangeIncludesBoundaries(t *testing.T) {
	store, err := openAPIDiagnosticStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	start := time.Date(2026, 11, 29, 8, 10, 56, 0, time.UTC)
	for _, offset := range []time.Duration{-time.Millisecond, 0, time.Second - time.Nanosecond, time.Second} {
		store.append(apiDiagnostic{Method: "POST", URL: "https://api.example", CreatedAt: start.Add(offset), RequestBody: `{"model":"fixture"}`})
	}
	h := &Host{account: &account{apiLogs: store}}
	for _, test := range []struct {
		query  string
		status int
		ids    []uint
	}{
		{"?start_time=2026-11-29T08:10:56Z&end_time=2026-11-29T08:10:56.999999999Z", 200, []uint{3, 2}},
		{"?start_time=2026-11-29T16:10:56%2B08:00&end_time=2026-11-29T08:10:56Z", 200, []uint{2}},
		{"?start_time=2026-11-29T08:10:56Z", 200, []uint{4, 3, 2}},
		{"?end_time=2026-11-29T08:10:56Z", 200, []uint{2, 1}},
		{"?start_time=2026-11-29T08:10:56Z&end_time=2026-11-29T08:10:56.999Z&model=other", 200, nil},
		{"?start_time=invalid", 400, nil},
		{"?end_time=", 400, nil},
		{"?start_time=2026-11-29T08:10:57Z&end_time=2026-11-29T08:10:56Z", 400, nil},
	} {
		w := httptest.NewRecorder()
		h.accountAction(w, httptest.NewRequest("GET", "/diagnostics/export"+test.query, nil), "diagnostics/export")
		if w.Code != test.status {
			t.Fatalf("%s: status=%d", test.query, w.Code)
		}
		if test.status != 200 {
			continue
		}
		var body struct {
			Entries []apiDiagnostic `json:"entries"`
		}
		if json.Unmarshal(w.Body.Bytes(), &body) != nil || len(body.Entries) != len(test.ids) {
			t.Fatalf("%s: wrong exported count", test.query)
		}
		for index, entry := range body.Entries {
			if entry.ID != test.ids[index] {
				t.Fatalf("%s: wrong record %d", test.query, entry.ID)
			}
		}
	}
}
