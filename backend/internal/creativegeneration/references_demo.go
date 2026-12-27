//go:build shootdemo

package creativegeneration

import (
	"os"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func ComposeReferences(gateway *gw.Service, currency string, media *creativemedia.Service, credential func(string) (string, bool)) (Composed, error) {
	if credential == nil {
		credential = os.LookupEnv
	}
	key := func() string { k, _ := credential("BEATAI_API_KEY"); return k }
	if key() == "" {
		return Compose(gateway, currency, media, credential)
	}
	return composeWith(gateway, currency, media, credential, func(cfg *Config, currency string) ([]gw.ImagePolicy, error) {
		p, err := gw.BeatPolicy(currency)
		if err != nil {
			return nil, err
		}
		fetch, err := creativemedia.NewGenerationHTTPFetcher([]string{gw.BeatHost, "api.beatapi.io"})
		if err != nil {
			return nil, err
		}
		cfg.handoffInterval = 5 * time.Second
		cfg.Fetchers[p.Target.DeploymentID] = fetch
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Target.DeploymentID, Version: gw.BeatVersion, Adapter: gw.NewBeatImages(gw.NewHTTPClient(75*time.Second), key), Available: func() bool { return key() != "" }})
		return []gw.ImagePolicy{p}, nil
	})
}
