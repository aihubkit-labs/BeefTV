package aihubkit

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLoginRejectionExplainsVerificationWithoutLeakingRemoteDetails(t *testing.T) {
	for _, tc := range []struct {
		name    string
		message string
		want    string
	}{
		{"verification required", "Turnstile token 为空", "平台要求人机验证，当前客户端尚未接入此验证，暂时无法登录；请使用平台官网"},
		{"verification rejected", "Turnstile 校验失败，请刷新重试！", "平台人机验证失败，请重新验证后重试"},
		{"credentials rejected", "用户名或密码错误，或用户已被封禁", "用户名或密码错误，或账号已被禁用"},
		{"English credentials rejected", "Username or password is incorrect, or user has been banned", "用户名或密码错误，或账号已被禁用"},
		{"password login disabled", "管理员关闭了密码登录", "平台已关闭密码登录，请使用平台官网提供的登录方式"},
		{"English password login disabled", "Password login has been disabled by administrator", "平台已关闭密码登录，请使用平台官网提供的登录方式"},
		{"unrecognized error", "internal error https://private.example?token=secret", "平台操作未成功，请检查输入、账号状态或稍后重试"},
		{"known error with appended secret", "Turnstile token 为空 secret", "平台操作未成功，请检查输入、账号状态或稍后重试"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requests := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.URL.Path != "/api/user/login" {
					t.Error("rejected login requested management credentials")
				}
				json.NewEncoder(w).Encode(map[string]any{"success": false, "message": tc.message})
			}))
			defer server.Close()
			c := &client{origin: server.URL, http: server.Client()}
			user, token, err := c.login(context.Background(), "fixture", "fixture-password")
			if err == nil || err.Error() != "账号密码验证失败："+tc.want || user.ID != 0 || token != "" || requests != 1 {
				t.Fatalf("rejection was not safely surfaced: err=%v requests=%d", err, requests)
			}
		})
	}
}

func TestGroupRatiosPreservePlatformNumberAndLabel(t *testing.T) {
	var groups map[string]Group
	input := `{"standard":{"desc":"Standard","ratio":1.25},"auto":{"desc":"Automatic","ratio":"自动"}}`
	if err := json.Unmarshal([]byte(input), &groups); err != nil {
		t.Fatal(err)
	}
	if groups["standard"].Ratio != 1.25 || groups["auto"].Ratio != "自动" {
		t.Fatal("platform pricing metadata was changed")
	}
	data, err := json.Marshal(groups)
	if err != nil {
		t.Fatal(err)
	}
	var sessionGroups map[string]Group
	if err := json.Unmarshal(data, &sessionGroups); err != nil || sessionGroups["auto"].Ratio != "自动" {
		t.Fatal("automatic pricing label did not survive session serialization")
	}
	for _, ratio := range []string{`null`, `true`, `{}`, `[]`} {
		var group Group
		if json.Unmarshal([]byte(`{"desc":"Invalid","ratio":`+ratio+`}`), &group) == nil {
			t.Fatal("invalid group pricing metadata was accepted")
		}
	}
}
