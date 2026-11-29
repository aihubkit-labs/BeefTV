package aihubkit

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type apiDiagnosticLabels struct {
	Group string `json:"group"`
	Model string `json:"model"`
}

func diagnosticLabels(headersJSON, body, address string, keys map[string]string) apiDiagnosticLabels {
	var fields map[string]json.RawMessage
	_ = json.Unmarshal([]byte(body), &fields)
	var labels apiDiagnosticLabels
	_ = json.Unmarshal(fields["group"], &labels.Group)
	_ = json.Unmarshal(fields["model"], &labels.Model)
	if parsed, err := url.Parse(address); err == nil {
		if labels.Group == "" {
			labels.Group = parsed.Query().Get("group")
		}
		if labels.Model == "" {
			labels.Model = parsed.Query().Get("model")
		}
	}
	var headers http.Header
	_ = json.Unmarshal([]byte(headersJSON), &headers)
	parts := strings.Fields(headers.Get("Authorization"))
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		for group, key := range keys {
			if key != "" && parts[1] == key {
				labels.Group = group
				break
			}
		}
	}
	return labels
}

func (labels apiDiagnosticLabels) matches(query url.Values) bool {
	return (!query.Has("group") || labels.Group == query.Get("group")) &&
		(!query.Has("model") || labels.Model == query.Get("model"))
}

type apiDiagnosticTimeRange struct {
	start, end *time.Time
}

func diagnosticTimeRange(query url.Values) (apiDiagnosticTimeRange, error) {
	var bounds apiDiagnosticTimeRange
	for _, field := range []struct {
		name   string
		target **time.Time
	}{{"start_time", &bounds.start}, {"end_time", &bounds.end}} {
		if query.Has(field.name) {
			value, err := time.Parse(time.RFC3339Nano, query.Get(field.name))
			if err != nil {
				return bounds, fmt.Errorf("时间参数无效，请提供包含时区的时间")
			}
			*field.target = &value
		}
	}
	if bounds.start != nil && bounds.end != nil && bounds.start.After(*bounds.end) {
		return bounds, fmt.Errorf("开始时间不能晚于结束时间")
	}
	return bounds, nil
}

func (bounds apiDiagnosticTimeRange) contains(value time.Time) bool {
	return (bounds.start == nil || !value.Before(*bounds.start)) && (bounds.end == nil || !value.After(*bounds.end))
}

func (a *account) diagnosticKeys() map[string]string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	keys := make(map[string]string, len(a.keys))
	for group, key := range a.keys {
		keys[group] = key
	}
	return keys
}
