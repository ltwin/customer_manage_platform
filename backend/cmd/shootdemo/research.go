//go:build shootdemo

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/webfetch"
)

// Match the main workspace's opt-in web tools. The local demo owns both the
// worker and HTTP service. No credentials means no external research tools.
func enableResearch(agent *creativeagent.Service, media *creativemedia.Service, allowFakeIP bool, version string) error {
	fetcher, err := webfetch.FromEnv(os.Getenv)
	if err != nil {
		return err
	}
	routes := socialsearch.Routes{}
	if key := strings.TrimSpace(os.Getenv("SOCIAL_DATAX_API_KEY")); key != "" && (version == "v27" || version == "v28" || version == "v29" || version == "v30" || usesIntent(version)) {
		routes[socialsearch.XHS] = socialsearch.NewDataX(key)
	}
	if key := strings.TrimSpace(os.Getenv("SERPAPI_API_KEY")); key != "" && (version == "v29" || (version == "v30" || usesIntent(version)) && os.Getenv("PINTEREST_PROVIDER") == "serpapi") {
		routes[socialsearch.Pinterest] = socialsearch.NewSerpPins(key)
	}
	if version == "v30" || usesIntent(version) {
		provider := strings.TrimSpace(os.Getenv("PINTEREST_PROVIDER"))
		key := strings.TrimSpace(os.Getenv("APIFY_API_KEY"))
		if usesIntent(version) && key != "" && (provider == "" || provider == "imbuedata") {
			routes[socialsearch.Pinterest] = socialsearch.NewImbueData(key, "var/"+version+"/pages")
		} else if (provider == "" || provider == "silentflow") && key != "" {
			routes[socialsearch.Pinterest] = socialsearch.NewSilentflow(key, "var/"+version+"/pinterest")
		}
	}
	if len(routes) > 0 {
		agent.SetSocialSearch(routes)
	} else if fetcher == nil {
		return err
	}
	var opener creativemedia.WebImageOpener
	if allowFakeIP {
		opener = creativemedia.NewWebImageFetcherWithOptions(creativemedia.WithAllowLocalDevFakeIP(true))
	}
	importer, err := creativemedia.NewWebImageImporter(media, opener)
	if err != nil {
		return err
	}
	if fetcher != nil {
		agent.SetWebFetcher(fetcher)
	}
	agent.SetWebImageImporter(importer)
	return nil
}

func (d *demo) referenceChoice(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	fail := func(status int, msg string) {
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "reference_choice", "message": msg}})
	}
	if r.Method != http.MethodGet && (r.Method != http.MethodPost || r.Header.Get("Origin") != d.origin) {
		fail(403, "请在本机演示项目中选择参考")
		return
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := d.deps.Auth.ParseToken(token)
	if !ok || err != nil {
		fail(401, "请重新登录演示库")
		return
	}
	scope := d.db.ScopeFor(auth.AccountContext{AccountID: account})
	if r.Method == http.MethodGet {
		q := r.URL.Query()
		detail, err := d.deps.CreativeAgent.ShootResult(r.Context(), scope, q.Get("run"), q.Get("block"))
		if err != nil {
			fail(404, "回看已过期或暂不可用")
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"result": detail.Result})
		return
	}
	var pick creativeagent.ReferenceChoice
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&pick) != nil {
		fail(400, "请选择对应检索中的候选图")
		return
	}
	result, err := d.deps.CreativeAgent.PickReferences(r.Context(), scope, pick)
	if err != nil {
		fail(409, "无法导入所选原图。请检查图源和画布权限，或改用本地参考。")
		return
	}
	_ = json.NewEncoder(w).Encode(result)
}
