//go:build shootdemo

package main

import (
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
)

func TestShootDemoSearchFailure(t *testing.T) {
	for _, tc := range []struct {
		kind         string
		err          error
		code, detail string
	}{
		{"note", socialsearch.ErrUnavailable, "social_unavailable", "笔记搜索"},
		{"image", socialsearch.ErrUnavailable, "social_unavailable", "图片搜索"},
		{"note", socialsearch.ErrCredits, "social_credits", "积分不足"},
		{"note", socialsearch.ErrBusy, "social_busy", "频繁"},
		{"note", socialsearch.ErrPageExpired, "social_expired", "翻页"},
		{"note", socialsearch.ErrRemote, "social_remote", "响应"},
	} {
		if code, msg := searchFailure(tc.kind, tc.err); code != tc.code || !strings.Contains(msg, tc.detail) {
			t.Errorf("got %s %s for %v", code, msg, tc.err)
		}
	}
}
