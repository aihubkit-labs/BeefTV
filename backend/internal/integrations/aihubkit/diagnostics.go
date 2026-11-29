package aihubkit

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

const (
	apiDiagnosticRetention = 500
	apiDiagnosticBodyLimit = 4 << 20
)

var base64Token = regexp.MustCompile(`^[A-Za-z0-9+/=_-]+$`)
var errInvalidDiagnosticRetention = errors.New("保留条数须为正整数")

type apiDiagnostic struct {
	ID                   uint      `gorm:"primaryKey" json:"id"`
	CreatedAt            time.Time `gorm:"index" json:"created_at"`
	Method               string    `json:"method"`
	URL                  string    `json:"url"`
	RequestProto         string    `json:"request_proto"`
	RequestHost          string    `json:"request_host"`
	RequestTarget        string    `json:"request_target"`
	RequestContentLength *int64    `json:"request_content_length,omitempty"`
	ResponseProto        string    `json:"response_proto"`
	ResponseStatusLine   string    `json:"response_status_line"`
	RequestHeaders       string    `gorm:"type:text" json:"request_headers"`
	RequestBody          string    `gorm:"type:text" json:"request_body"`
	ResponseStatus       int       `json:"response_status"`
	ResponseHeaders      string    `gorm:"type:text" json:"response_headers"`
	ResponseBody         string    `gorm:"type:text" json:"response_body"`
	DurationMS           int64     `json:"duration_ms"`
	Error                string    `gorm:"type:text" json:"error,omitempty"`
	RequestBodyBytes     int64     `json:"request_body_bytes"`
	ResponseBodyBytes    int64     `json:"response_body_bytes"`
	Group                string    `gorm:"-" json:"group"`
	Model                string    `gorm:"-" json:"model"`
}

type apiDiagnosticSummary struct {
	ID                uint      `json:"id"`
	CreatedAt         time.Time `json:"created_at"`
	Method            string    `json:"method"`
	URL               string    `json:"url"`
	ResponseStatus    int       `json:"response_status"`
	DurationMS        int64     `json:"duration_ms"`
	Error             string    `json:"error,omitempty"`
	RequestBodyBytes  int64     `json:"request_body_bytes"`
	ResponseBodyBytes int64     `json:"response_body_bytes"`
	Group             string    `json:"group"`
	Model             string    `json:"model"`
}

type apiDiagnosticStore struct {
	db        *gorm.DB
	mu        sync.Mutex
	retention atomic.Int64
}

type apiDiagnosticPreference struct {
	ID        uint `gorm:"primaryKey"`
	Retention int
}

type apiDiagnosticSettings struct {
	Retention int `json:"retention"`
}

func openAPIDiagnosticStore(dir string) (*apiDiagnosticStore, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "aihubkit-api-diagnostics.sqlite")
	db, err := gorm.Open(sqlite.Open(path+"?_busy_timeout=5000&_journal_mode=WAL"), &gorm.Config{})
	if err != nil {
		return nil, err
	}
	if err := db.AutoMigrate(&apiDiagnostic{}, &apiDiagnosticPreference{}); err != nil {
		return nil, err
	}
	preference := apiDiagnosticPreference{ID: 1, Retention: apiDiagnosticRetention}
	if err := db.FirstOrCreate(&preference, 1).Error; err != nil {
		return nil, err
	}
	if preference.Retention <= 0 {
		return nil, fmt.Errorf("诊断日志保留条数无效")
	}
	_ = os.Chmod(path, 0600)
	store := &apiDiagnosticStore{db: db}
	store.retention.Store(int64(preference.Retention))
	return store, nil
}

func (s *apiDiagnosticStore) settings() apiDiagnosticSettings {
	return apiDiagnosticSettings{Retention: int(s.retention.Load())}
}

func (s *apiDiagnosticStore) setRetention(limit int) error {
	if limit <= 0 {
		return errInvalidDiagnosticRetention
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Save(&apiDiagnosticPreference{ID: 1, Retention: limit}).Error; err != nil {
			return err
		}
		return pruneAPIDiagnostics(tx, limit)
	}); err != nil {
		return err
	}
	s.retention.Store(int64(limit))
	return nil
}

func pruneAPIDiagnostics(db *gorm.DB, limit int) error {
	latest := db.Model(&apiDiagnostic{}).Select("id").Order("id DESC").Limit(limit)
	return db.Where("id NOT IN (?)", latest).Delete(&apiDiagnostic{}).Error
}

func (s *apiDiagnosticStore) record(req *http.Request, requestBody, responseBody []byte, status int, responseHeaders http.Header, started time.Time, callErr error) {
	s.append(makeAPIDiagnostic(req, requestBody, responseBody, status, responseHeaders, started, callErr))
}

func makeAPIDiagnostic(req *http.Request, requestBody, responseBody []byte, status int, responseHeaders http.Header, started time.Time, callErr error) apiDiagnostic {
	if req == nil {
		return apiDiagnostic{}
	}
	requestHeaders, _ := json.Marshal(req.Header)
	responseHeadersJSON, _ := json.Marshal(responseHeaders)
	storedResponseBody := responseBody
	if len(responseBody) > 0 && isDiagnosticBinaryResponse(responseHeaders.Get("Content-Type")) {
		storedResponseBody = []byte(binaryDiagnosticPlaceholder(responseBody))
	}
	entry := apiDiagnostic{
		CreatedAt:         started,
		Method:            req.Method,
		URL:               diagnosticURL(req.URL),
		RequestProto:      req.Proto,
		RequestHost:       req.Host,
		RequestHeaders:    string(requestHeaders),
		RequestBody:       diagnosticBody(requestBody),
		ResponseStatus:    status,
		ResponseHeaders:   string(responseHeadersJSON),
		ResponseBody:      diagnosticBody(storedResponseBody),
		DurationMS:        time.Since(started).Milliseconds(),
		RequestBodyBytes:  int64(len(requestBody)),
		ResponseBodyBytes: int64(len(responseBody)),
	}
	if req.URL != nil {
		entry.RequestTarget = req.URL.RequestURI()
		if entry.RequestHost == "" {
			entry.RequestHost = req.URL.Host
		}
	}
	if req.ContentLength > 0 {
		length := req.ContentLength
		entry.RequestContentLength = &length
	}
	if callErr != nil {
		entry.Error = callErr.Error()
	}
	return entry
}

func isDiagnosticBinaryResponse(contentType string) bool {
	contentType = strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	if contentType == "" || strings.HasPrefix(contentType, "text/") || strings.Contains(contentType, "json") || strings.Contains(contentType, "xml") {
		return false
	}
	return true
}

func (s *apiDiagnosticStore) append(entry apiDiagnostic) {
	if s == nil || s.db == nil || entry.Method == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db.Create(&entry).Error != nil {
		return
	}
	_ = pruneAPIDiagnostics(s.db, int(s.retention.Load()))
}

func (s *apiDiagnosticStore) all() ([]apiDiagnostic, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("诊断日志尚未初始化")
	}
	var entries []apiDiagnostic
	err := s.db.Order("id DESC").Limit(int(s.retention.Load())).Find(&entries).Error
	return entries, err
}

func (s *apiDiagnosticStore) summaries(keys map[string]string) ([]apiDiagnosticSummary, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("诊断日志尚未初始化")
	}
	// Project only filter fields from JSON instead of loading full messages for the list.
	var rows []struct {
		Summary        apiDiagnosticSummary `gorm:"embedded"`
		RequestHeaders string
		RequestBody    string
	}
	err := s.db.Model(&apiDiagnostic{}).Select(`id, created_at, method, url, response_status, duration_ms, error, request_body_bytes, response_body_bytes, request_headers,
		CASE WHEN json_valid(request_body) THEN json_object('model', json_extract(request_body, '$.model'), 'group', json_extract(request_body, '$.group')) ELSE '{}' END AS request_body`).Order("id DESC").Limit(int(s.retention.Load())).Find(&rows).Error
	entries := make([]apiDiagnosticSummary, 0, len(rows))
	for _, row := range rows {
		labels := diagnosticLabels(row.RequestHeaders, row.RequestBody, row.Summary.URL, keys)
		row.Summary.Group, row.Summary.Model = labels.Group, labels.Model
		entries = append(entries, row.Summary)
	}
	return entries, err
}

func (s *apiDiagnosticStore) detail(id uint) (apiDiagnostic, error) {
	var entry apiDiagnostic
	err := s.db.First(&entry, id).Error
	return entry, err
}

func (s *apiDiagnosticStore) close() {
	if s == nil || s.db == nil {
		return
	}
	if db, err := s.db.DB(); err == nil {
		_ = db.Close()
	}
}

func diagnosticURL(value *url.URL) string {
	if value == nil {
		return ""
	}
	copy := *value
	copy.User = nil
	return copy.String()
}

func diagnosticBody(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	var value any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if json.Valid(raw) && decoder.Decode(&value) == nil {
		// Keep the original body bytes unless a file payload needs replacing.
		if !containsDiagnosticFile(value) {
			return string(raw)
		}
		value = omitBase64(value)
		encoded, err := json.Marshal(value)
		if err == nil {
			raw = encoded
		}
	} else if isLargeBase64(string(raw)) {
		raw = []byte(base64Placeholder(decodeBase64Payload(string(raw))))
	}
	return string(raw)
}

func containsDiagnosticFile(value any) bool {
	switch value := value.(type) {
	case map[string]any:
		for _, item := range value {
			if containsDiagnosticFile(item) {
				return true
			}
		}
	case []any:
		for _, item := range value {
			if containsDiagnosticFile(item) {
				return true
			}
		}
	case string:
		return strings.Contains(value, ";base64,") || isLargeBase64(value)
	}
	return false
}

func omitBase64(value any) any {
	switch value := value.(type) {
	case map[string]any:
		for key, item := range value {
			value[key] = omitBase64(item)
		}
		return value
	case []any:
		for index, item := range value {
			value[index] = omitBase64(item)
		}
		return value
	case string:
		if strings.Contains(value, ";base64,") {
			prefix, payload, _ := strings.Cut(value, ",")
			decoded := decodeBase64Payload(payload)
			return prefix + "," + base64Placeholder(decoded)
		}
		if isLargeBase64(value) {
			return base64Placeholder(decodeBase64Payload(value))
		}
		return value
	default:
		return value
	}
}

func decodeBase64Payload(value string) []byte {
	value = strings.TrimSpace(value)
	for _, encoding := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if decoded, err := encoding.DecodeString(value); err == nil {
			return decoded
		}
	}
	return []byte(value)
}

func isLargeBase64(value string) bool {
	value = strings.TrimSpace(value)
	return len(value) >= 4096 && base64Token.MatchString(value)
}

func base64Placeholder(value []byte) string {
	sum := sha256.Sum256(value)
	return fmt.Sprintf("[Base64/文件内容已省略：%d 字节，SHA-256 %s]", len(value), hex.EncodeToString(sum[:]))
}

func binaryDiagnosticPlaceholder(value []byte) string {
	sum := sha256.Sum256(value)
	return fmt.Sprintf("[二进制响应已省略：%d 字节，SHA-256 %s]", len(value), hex.EncodeToString(sum[:]))
}
