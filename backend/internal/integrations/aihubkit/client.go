// Package aihubkit contains the optional account and storage integration. It
// deliberately does not replace the official provider/plugin implementations.
package aihubkit

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"strconv"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/integrations/aihubkit/branding"
	"infinite-canvas/backend/internal/outbound"
)

const Origin = "https://apimodel.aihubkit.com"
const credentialPrefix = "aihubkit:"

var errHubConnection = errors.New("无法连接平台，请稍后重试")

type hubConnectionError struct {
	phase     string
	retryable bool
}

func (e *hubConnectionError) Error() string {
	return fmt.Sprintf("%s（%s）", errHubConnection, e.phase)
}

type User struct {
	ID          int    `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Group       string `json:"group"`
	Status      int    `json:"status"`
	Quota       int64  `json:"quota"`
	UsedQuota   int64  `json:"used_quota"`
}
type Group struct {
	Desc  string `json:"desc"`
	Ratio any    `json:"ratio"` // The platform returns a number or an automatic-pricing label.
}

func (g *Group) UnmarshalJSON(data []byte) error {
	type wireGroup Group
	var value wireGroup
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	switch value.Ratio.(type) {
	case float64, string:
		*g = Group(value)
		return nil
	default:
		return errors.New("平台分组倍率格式无效")
	}
}

type CatalogModel struct {
	ID        string   `json:"id"`
	Type      string   `json:"model_type"`
	Endpoints []string `json:"supported_endpoint_types"`
}
type client struct {
	origin               string
	platformName         string
	brand                *branding.Service
	http                 *http.Client
	uploadHTTP           *http.Client
	apiDiagnosticCapture *apiDiagnosticCapture
}

type apiDiagnosticCapture struct {
	mu             sync.Mutex
	store          *apiDiagnosticStore
	pending        []apiDiagnostic
	capturePending bool
}

func (c *client) recordAPI(req *http.Request, requestBody, responseBody []byte, response *http.Response, started time.Time, callErr error) {
	status := 0
	var headers http.Header
	if response != nil {
		status, headers = response.StatusCode, response.Header
	}
	entry := makeAPIDiagnostic(req, requestBody, responseBody, status, headers, started, callErr)
	if response != nil {
		entry.ResponseProto, entry.ResponseStatusLine = response.Proto, response.Status
		if response.Proto != "" {
			entry.RequestProto = response.Proto
		}
	}
	c.recordDiagnostic(entry)
}

func (c *client) recordDiagnostic(entry apiDiagnostic) {
	state := c.apiDiagnosticCapture
	if state == nil {
		return
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.store != nil {
		state.store.append(entry)
		return
	}
	if state.capturePending {
		state.pending = append(state.pending, entry)
	}
}

func (c *client) beginAPILogCapture() {
	if c.apiDiagnosticCapture == nil {
		c.apiDiagnosticCapture = &apiDiagnosticCapture{}
	}
	state := c.apiDiagnosticCapture
	state.mu.Lock()
	state.store = nil
	state.pending = nil
	state.capturePending = true
	state.mu.Unlock()
}

func (c *client) setAPILogs(store *apiDiagnosticStore) {
	if c.apiDiagnosticCapture == nil {
		c.apiDiagnosticCapture = &apiDiagnosticCapture{}
	}
	state := c.apiDiagnosticCapture
	state.mu.Lock()
	defer state.mu.Unlock()
	state.store = store
	state.capturePending = false
	if store != nil {
		for _, entry := range state.pending {
			store.append(entry)
		}
		state.pending = nil
	} else {
		state.pending = nil
	}
}

func newClient() *client {
	h := outbound.OutboundHTTPClient(45 * time.Second)
	h.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	uploadHTTP := outbound.OutboundHTTPClient(10 * time.Minute)
	uploadHTTP.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &client{origin: Origin, platformName: "aihubkit", http: h, uploadHTTP: uploadHTTP, apiDiagnosticCapture: &apiDiagnosticCapture{}}
}

func (c *client) upstreamOrigin() string {
	if c.brand != nil && c.brand.Current().ID != "" {
		return c.brand.Current().APIOrigin
	}
	return c.origin
}

func (c *client) accountOrigin() string {
	if c.brand != nil && c.brand.Current().ID != "" {
		return c.brand.Current().Origin
	}
	return c.origin
}

func (c *client) displayName() string {
	if c.brand != nil && c.brand.Current().ID != "" {
		return c.brand.Current().PlatformName
	}
	if c.platformName != "" {
		return c.platformName
	}
	return "aihubkit"
}

// Remote error bodies and transport errors may contain credentials or signed
// URLs. Failure messages are mapped from an exact allowlist rather than echoed.
func (c *client) call(ctx context.Context, method, path string, payload any, token string, userID int, result any) error {
	var body io.Reader
	var requestBody []byte
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		requestBody = b
		body = bytes.NewReader(b)
	}
	r, err := http.NewRequestWithContext(ctx, method, c.upstreamOrigin()+path, body)
	if err != nil {
		return errors.New("平台请求无效")
	}
	r.Header.Set("Accept", "application/json")
	if payload != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	if userID > 0 {
		r.Header.Set("New-Api-User", strconv.Itoa(userID))
	}
	started := time.Now()
	var trace outbound.TransportTrace
	resp, err := c.http.Do(trace.Attach(r))
	if err != nil {
		c.recordAPI(r, requestBody, nil, nil, started, err)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		_, phase := trace.Result(err)
		label := map[string]string{"dns": "域名解析失败", "connect": "网络或代理连接失败", "tls": "TLS 连接失败", "request": "发送请求时连接中断", "response_wait": "等待响应时连接中断", "response": "读取响应时连接中断"}[phase]
		if label == "" {
			label = "网络连接失败"
		}
		var certificate *tls.CertificateVerificationError
		return &hubConnectionError{phase: label, retryable: !errors.As(err, &certificate)}
	}
	defer resp.Body.Close()
	responseBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	c.recordAPI(r, requestBody, responseBody, resp, started, readErr)
	if readErr != nil {
		return errors.New("平台响应读取失败")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return errors.New("平台拒绝请求，请检查账号权限、凭据和额度")
	}
	var envelope struct {
		Success bool            `json:"success"`
		Data    json.RawMessage `json:"data"`
		Object  string          `json:"object"`
		Message string          `json:"message"`
	}
	if err := json.Unmarshal(responseBody, &envelope); err != nil {
		return errors.New("平台响应格式无效")
	}
	if !envelope.Success && envelope.Object != "list" {
		return platformOperationError(envelope.Message)
	}
	if result != nil && json.Unmarshal(envelope.Data, result) != nil {
		return errors.New("平台响应数据无效")
	}
	return nil
}

func platformOperationError(message string) error {
	// These are public account errors from the platform, never provider details.
	switch message {
	case "Turnstile token 为空":
		return errors.New("平台要求人机验证，当前客户端尚未接入此验证，暂时无法登录；请使用平台官网")
	case "Turnstile 校验失败，请刷新重试！":
		return errors.New("平台人机验证失败，请重新验证后重试")
	case "用户名或密码错误，或用户已被封禁", "Username or password is incorrect, or user has been banned":
		return errors.New("用户名或密码错误，或账号已被禁用")
	case "管理员关闭了密码登录", "Password login has been disabled by administrator":
		return errors.New("平台已关闭密码登录，请使用平台官网提供的登录方式")
	default:
		return errors.New("平台操作未成功，请检查输入、账号状态或稍后重试")
	}
}

func (c *client) login(ctx context.Context, username, password string) (User, string, error) {
	// The dashboard session is used only to acquire the management token. It is
	// never copied to the WebView or the general-purpose object upload client.
	jar, _ := cookiejar.New(nil)
	loginHTTP := *c.http
	loginHTTP.Jar = jar
	loginClient := *c
	loginClient.http = &loginHTTP
	var user User
	err := loginClient.call(ctx, "POST", "/api/user/login", map[string]string{"username": username, "password": password}, "", 0, &user)
	if err != nil {
		return User{}, "", fmt.Errorf("账号密码验证失败：%w", err)
	}
	if user.ID <= 0 || user.Status != 1 {
		return User{}, "", errors.New("账号不可用，或该账号需要其他登录验证")
	}
	var token string
	if err := loginClient.call(ctx, "GET", "/api/user/token", nil, "", user.ID, &token); err != nil {
		return User{}, "", fmt.Errorf("获取账号管理凭据失败：%w", err)
	}
	if strings.TrimSpace(token) == "" {
		return User{}, "", errors.New("未取得账号管理凭据")
	}
	return user, token, nil
}
