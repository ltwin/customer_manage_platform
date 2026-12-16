package creativegeneration_test

import (
	"bytes"
	"encoding/base64"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs/versionedfstest"
)

func TestComposeIndependentImageSuppliers(t *testing.T) {
	t.Setenv("CREATIVE_GENERATION_PROTECTION_KEY", base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)))
	db, err := store.Open(t.Context(), storetest.NewURL(t))
	must(t, err)
	t.Cleanup(db.Close)
	must(t, db.MigrateCreativeJobs(t.Context()))
	cat, err := gw.DefaultCatalog(func(string) (string, bool) { return "", false })
	must(t, err)
	gateway, err := gw.New(gw.Config{Catalog: cat, DefaultBudget: gw.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 1_000_000}})
	must(t, err)
	mc := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(mc, versionedfstest.NewMemory("local"), creativemedia.NewVerifier(mc), bytes.Repeat([]byte{2}, 32), "/media")
	must(t, err)
	videoCount := 0
	if slices.ContainsFunc(media.Capabilities().Formats, func(f creativemedia.Format) bool { return f.Mime == "video/mp4" }) {
		videoCount = 1
	}
	for _, tc := range []struct {
		name   string
		values map[string]string
		models int
		reason string
	}{
		{"unconfigured", nil, 0, "API_KEY"},
		{"existing_only", map[string]string{"AICODEWITH_API_KEY": "a"}, 5, ""},
		{"krill_only", map[string]string{"KRILL_AI_API_KEY": "k"}, 2, ""},
		{"ai_and_krill", map[string]string{"AICODEWITH_API_KEY": "a", "KRILL_AI_API_KEY": "k"}, 5, ""},
		{"all", map[string]string{"AICODEWITH_API_KEY": "a", "KRILL_AI_API_KEY": "k", "RUNNINGHUB_API_KEY": "r"}, 8 + videoCount, ""},
		{"runninghub_only", map[string]string{"RUNNINGHUB_API_KEY": "r"}, 8 + videoCount, ""},
		{"rh_and_krill", map[string]string{"KRILL_AI_API_KEY": "k", "RUNNINGHUB_API_KEY": "r"}, 8 + videoCount, ""},
		{"both", map[string]string{"AICODEWITH_API_KEY": "a", "RUNNINGHUB_API_KEY": "r"}, 8 + videoCount, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := creativegeneration.Compose(gateway, "USD", media, func(k string) (string, bool) { v, ok := tc.values[k]; return v, ok })
			must(t, err)
			if tc.values["RUNNINGHUB_API_KEY"] != "" && c.Service == nil {
				t.Fatal("recovery service disabled with admission")
			}
			if c.Service != nil {
				queue, err := db.NewJobRuntime(c.Service.Handlers(), nil)
				must(t, err)
				c.Service.SetRuntime(queue)
			}
			models := c.Product.Models()
			if len(models) != tc.models {
				t.Fatalf("models=%d want %d", len(models), tc.models)
			}
			if tc.reason != "" && !strings.Contains(c.Disabled, tc.reason) {
				t.Fatalf("reason %q", c.Disabled)
			}
			canonical := []string{
				"gpt-image-2", "gpt-image-2.5-sunburst", "gpt-image-2.5-flare",
				"gpt-image-2.6-sunburst", "gpt-image-2.6-flare",
				"nano-banana-pro", "nano-banana-2", "nano-banana-2.1",
				"minimax-h3",
			}
			lastPos := -1
			seen := map[string]bool{}
			for _, m := range models {
				if seen[m.Key] {
					t.Fatalf("duplicated model %s", m.Key)
				}
				seen[m.Key] = true
				pos := slices.Index(canonical, m.Key)
				if pos <= lastPos {
					t.Fatalf("non-canonical model order at %s (%v)", m.Key, models)
				}
				lastPos = pos
				switch {
				case strings.HasPrefix(m.Key, "gpt-image-2.6-"):
					want := gw.AICodeWithImagePolicyVersion
					if tc.values["RUNNINGHUB_API_KEY"] != "" {
						want = gw.RunningHubGPT2526PolicyVersion
					} else if tc.values["KRILL_AI_API_KEY"] != "" {
						want = "krill-images-2026-11-09"
					}
					if m.ConfigurationRevision != want {
						t.Fatalf("%s first deployment revision=%s want %s", m.Key, m.ConfigurationRevision, want)
					}
					var qualityOpts, bgOpts []string
					for _, p := range m.Parameters {
						if p.Key == "quality" {
							qualityOpts = p.Options
						}
						if p.Key == "background" {
							bgOpts = p.Options
						}
					}
					if !slices.Equal(qualityOpts, []string{"low", "medium", "high", "xhigh", "max"}) {
						t.Fatalf("%s quality options=%v", m.Key, qualityOpts)
					}
					if !slices.Equal(bgOpts, []string{"auto", "opaque", "transparent"}) {
						t.Fatalf("%s background options=%v", m.Key, bgOpts)
					}
				case strings.HasPrefix(m.Key, "gpt-image-2.5-"):
					want := gw.AICodeWithImagePolicyVersion
					if tc.values["RUNNINGHUB_API_KEY"] != "" {
						want = gw.RunningHubGPT2526PolicyVersion
					}
					if m.ConfigurationRevision != want {
						t.Fatalf("%s first deployment revision=%s want %s", m.Key, m.ConfigurationRevision, want)
					}
				case m.Key == "gpt-image-2":
					want := gw.AICodeWithImagePolicyVersion
					if tc.values["RUNNINGHUB_API_KEY"] != "" {
						want = gw.RunningHubLegacyPolicyVersion
					}
					if m.ConfigurationRevision != want {
						t.Fatalf("%s first deployment revision=%s want %s", m.Key, m.ConfigurationRevision, want)
					}
					var bgOpts, ratioOpts []string
					for _, p := range m.Parameters {
						if p.Key == "background" {
							bgOpts = p.Options
						}
						if p.Key == "aspect_ratio" {
							ratioOpts = p.Options
						}
					}
					if tc.values["AICODEWITH_API_KEY"] != "" {
						if !slices.Equal(bgOpts, []string{"auto", "opaque", "transparent"}) || len(ratioOpts) == 0 || ratioOpts[0] != "auto" {
							t.Fatalf("gpt-image-2 merged options lost fallback capability: bg=%v ratio0=%v", bgOpts, ratioOpts)
						}
					} else if !slices.Equal(bgOpts, []string{"auto"}) || slices.Contains(ratioOpts, "auto") {
						t.Fatalf("gpt-image-2 runninghub-only options=%v %v", bgOpts, ratioOpts)
					}
				case m.Key == "minimax-h3":
					if m.Kind != "video" || m.ConfigurationRevision != gw.RunningHubMiniMaxH3PolicyVersion {
						t.Fatalf("minimax-h3 header=%+v", m)
					}
					var keys []string
					var modeParam, ratioParam, resParam, durParam creativegeneration.Parameter
					for _, p := range m.Parameters {
						keys = append(keys, p.Key)
						switch p.Key {
						case "generation_mode":
							modeParam = p
						case "aspect_ratio":
							ratioParam = p
						case "resolution":
							resParam = p
						case "duration":
							durParam = p
						}
					}
					if !slices.Equal(keys, []string{"generation_mode", "aspect_ratio", "resolution", "duration"}) {
						t.Fatalf("minimax-h3 parameter keys=%v", keys)
					}
					if modeParam.Default != "reference" || !slices.Equal(modeParam.Options, []string{"reference", "frames"}) || len(modeParam.Modes) != 0 {
						t.Fatalf("minimax-h3 generation_mode=%+v", modeParam)
					}
					if ratioParam.Default != "16:9" || !slices.Equal(ratioParam.Options, []string{"adaptive", "16:9", "9:16", "4:3", "3:4", "1:1", "21:9"}) || !slices.Equal(ratioParam.Modes, []string{"reference"}) {
						t.Fatalf("minimax-h3 aspect_ratio=%+v", ratioParam)
					}
					if len(resParam.Modes) != 0 || len(durParam.Modes) != 0 {
						t.Fatalf("minimax-h3 common params must not restrict modes: res=%+v dur=%+v", resParam, durParam)
					}
				}
				if m.Key == "nano-banana-2.1" && m.Label != "Nano Banana 2.1" {
					t.Fatalf("model label %q", m.Label)
				}
				if strings.HasPrefix(m.Key, "nano-banana") {
					for _, p := range m.Parameters {
						if p.Key == "quality" {
							t.Fatal("Nano inherited GPT quality")
						}
					}
				}
			}
			if seen["nano-banana-2.1"] != (tc.values["RUNNINGHUB_API_KEY"] != "") {
				t.Fatal("Nano Banana 2.1 availability must follow RunningHub key")
			}
			wantVideo := videoCount > 0 && tc.values["RUNNINGHUB_API_KEY"] != ""
			if seen["minimax-h3"] != wantVideo {
				t.Fatalf("video availability mismatch: got h3=%v want=%v", seen["minimax-h3"], wantVideo)
			}
		})
	}

	// 运行环境缺少 ffprobe（无 video/mp4 校验能力）时，绝不暴露视频模型，图片模型不受影响。
	t.Run("no_ffprobe_hides_video_models", func(t *testing.T) {
		noFFProbe := creativemedia.DefaultConfig()
		noFFProbe.FFProbe = ""
		mediaNoAV, err := creativemedia.NewService(noFFProbe, versionedfstest.NewMemory("local"), creativemedia.NewVerifier(noFFProbe), bytes.Repeat([]byte{2}, 32), "/media")
		must(t, err)
		c, err := creativegeneration.Compose(gateway, "USD", mediaNoAV, func(k string) (string, bool) {
			if k == "RUNNINGHUB_API_KEY" {
				return "r", true
			}
			return "", false
		})
		must(t, err)
		queue, err := db.NewJobRuntime(c.Service.Handlers(), nil)
		must(t, err)
		c.Service.SetRuntime(queue)
		models := c.Product.Models()
		if len(models) != 8 {
			t.Fatalf("without ffprobe want 8 image models only, got %d (%v)", len(models), models)
		}
		for _, m := range models {
			if m.Kind == "video" {
				t.Fatalf("unexpected video model exposed without ffprobe: %s", m.Key)
			}
		}
	})
}
