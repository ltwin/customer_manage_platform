package llmgateway

// DefaultCatalogVersion changes whenever a deployment entry, capability or
// price recipe below changes. It is persisted with every request, so an edit
// never rewrites an in-flight call.
const DefaultCatalogVersion = "deepseek-aicodewith-krill-claude-4router-gemini-2026-12-01"

// defaultContextWindowTokens is the input window built-in models use unless a
// steeper long-context upper bound requires a tighter cost cap.
// The providers read far more, but each turn resends the whole window and the
// first turn's hold is priced from it (see creativeagent's request ceiling),
// so the window is a cost decision, not a capability (owner 2026-10-14; raised
// from 128k to 256k by owner 2026-10-15).
const defaultContextWindowTokens = 256_000

// gpt62AstraContextWindowTokens caps GPT-6.2 Astra at 128K tokens (512 KiB max
// input) so its true >272K + 30-minute cache-write conservative upper bound
// ($20/M uncached input, $60/M output) stays within the 20 USD default monthly
// budget on a first-turn hold ($10.24 + $7.68 = $17.92 <= $20).
const gpt62AstraContextWindowTokens = 128_000

// priceSourceDeepSeek records where the rates came from and when, because a
// price recipe without a provenance cannot be reconciled against an invoice.
const priceSourceDeepSeek = "https://api-docs.deepseek.com/quick_start/pricing (read 2026-09-11)"

// priceSourceOpenAI records the official rates AiCodeWith bills against. It
// charges them times a channel discount (1–1.1 of 10 on the subscription
// channels), and falls back to a dearer channel when a cheap one is throttled,
// so the official rate is the only bound that always holds.
const priceSourceOpenAI = "https://artificialanalysis.ai/models (official OpenAI rates, read 2026-10-09); https://docs.aicodewith.ai/zh/docs/subscription-package-selection"

// priceSourceOpenAI62 records the conservative >272K + 30-minute cache-write
// official OpenAI GPT-6.2 upper-bound rates AiCodeWith bills against, read
// 2026-11-27 (short <=272K: sol $2/$2.50w/$0.10/$10, astra $8/$10w/$0.40/$40;
// long >272K 2x input / 1.5x output: sol $5w/$0.20/$15, astra $20w/$0.80/$60).
const priceSourceOpenAI62 = "official OpenAI API pricing (read 2026-11-27; conservative >272K + 30m cache-write upper bound: gpt-6.2-sol $5/$0.20/$15, gpt-6.2-astra $20/$0.80/$60); https://docs.aicodewith.ai/zh/docs/subscription-package-selection"

// priceSourceAnthropic records the official Claude rates AiCodeWith bills
// against, times a channel discount (1.9–6.5 of 10 on 2026-10-16).
const priceSourceAnthropic = "official Anthropic rates as of 2026-10-16 (Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, cache reads $0.20, five-minute writes 1.25x input); https://aicodewith.ai/zh/models quotes the same base rates"

// priceSourceGemini records the official Google Gemini 4 Standard rates
// AiCodeWith bills against (times channel discount 0.10–0.49 on 2026-12-01).
// For gemini-4-neon, AiCodeWith /api/v1/channels/pricing quotes $0.30/M cache
// read vs Google's $0.15/M; the catalog uses $0.30/M as the conservative upper
// bound. Implicit caching has no cache-write fee.
const priceSourceGemini = "https://ai.google.dev/gemini-api/docs/pricing (official Google Gemini 4 Standard rates, read 2026-12-01: hydrogen $1.50/$0.075/$7.50, neon $3.00/$0.15/$15.00); https://aicodewith.ai/api/v1/channels/pricing (read 2026-12-01, neon cache_read_price $0.30 upper bound)"

// deepSeekPeakWindows are the published UTC peak hours, Monday through Friday.
// Off-peak is half of peak, so every reservation is bounded by the peak rate.
func deepSeekPeakWindows() []PeakWindow {
	weekdays := []int{1, 2, 3, 4, 5}
	return []PeakWindow{
		{Weekdays: weekdays, StartHour: 1, EndHour: 4},
		{Weekdays: weekdays, StartHour: 6, EndHour: 10},
	}
}

// DefaultCatalog is the built-in deployment directory. Prices are integer
// micros of one USD per one million tokens. A model stays listed but disabled
// with a visible reason when its credential is not configured, so the product
// never advertises a capability the deployment cannot actually serve.
func DefaultCatalog(credential func(string) (string, bool)) (*Catalog, error) {
	if credential == nil {
		credential = osCredential
	}
	_, hasDeepSeek := credential("DEEPSEEK_API_KEY")
	disabled := ""
	if !hasDeepSeek {
		disabled = "未配置 DEEPSEEK_API_KEY"
	}

	// Two entries share one vendor model because the reasoning mode is fixed
	// per deployment: it changes both the output budget and whether an
	// explicit tool_choice is accepted at all.
	flash := Deployment{
		Provider:       ProviderOpenAICompatible,
		VendorKey:      "deepseek",
		DeploymentKey:  "deepseek/api/flash",
		BaseURL:        "https://api.deepseek.com",
		CredentialEnv:  "DEEPSEEK_API_KEY",
		RequestModelID: "deepseek-flash",
		// Non-thinking: the whole output budget goes to the answer and an
		// explicit tool_choice is honoured.
		Thinking: "disabled",
		// The retired aliases still answer, and are billed at the Flash price.
		AcceptedModelIDs: []string{"deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"},
		Capability: Capability{
			// Measured 2026-10-09 against the real API (non-thinking and
			// thinking): an image costs about 184 prompt tokens at 64–400 px
			// and levels off near 994 from 1600 px up (3000 px costs the same),
			// so the 4096-token bound per image in EstimateInputTokens holds
			// with room to spare.
			ImageInput:      true,
			ToolCalling:     true,
			ToolChoice:      true,
			JSONObject:      true,
			Temperature:     true,
			ContextTokens:   1_000_000,
			MaxOutputTokens: 384_000,
		},
		Price: PriceSchedule{
			Version:     "deepseek-flash-2026-09-11",
			Currency:    "USD",
			Source:      priceSourceDeepSeek,
			Peak:        Rate{InputCached: 6_000, InputUncached: 300_000, Output: 1_200_000},
			OffPeak:     Rate{InputCached: 3_000, InputUncached: 150_000, Output: 600_000},
			PeakWindows: deepSeekPeakWindows(),
		},
		// 429 is documented as "Rate Limit Reached: requests sent too quickly",
		// i.e. refused before processing. No other status is treated as free.
		// Evidence: the vendor's own error table (priceSourceDeepSeek's site,
		// read 2026-09-11), not a measured 429 — the live acceptance run never
		// reached the rate limit. A wrong entry here would license one duplicate
		// charge, so nothing is added without a documented pre-processing
		// refusal.
		UnacceptedStatuses: []int{429},
		// Our own conservative admission, well below the vendor's concurrency
		// allowance: this platform is one small deployment, not a fleet.
		QueryCapability:  "none",
		CancelCapability: "none",
		Enabled:          hasDeepSeek,
		DisabledReason:   disabled,
	}

	// The same deployment in thinking mode. Verified 2026-09-11 against the
	// real API: it answers 400 "Thinking mode does not support this
	// tool_choice", so the capability is refused before dispatch instead.
	// Verified 2026-11-27: DeepSeek native thinking effort tiers are low, high,
	// max (default high).
	flashThinking := flash
	flashThinking.DeploymentKey = "deepseek/api/flash-thinking"
	flashThinking.Thinking = "enabled"
	flashThinking.ReasoningEffort = "high"
	flashThinking.Capability.ToolChoice = false
	flashThinking.Capability.ReasoningEfforts = []string{"low", "high", "max"}

	pro := Deployment{
		Provider:         ProviderOpenAICompatible,
		VendorKey:        "deepseek",
		DeploymentKey:    "deepseek/api/v4-pro",
		BaseURL:          "https://api.deepseek.com",
		CredentialEnv:    "DEEPSEEK_API_KEY",
		RequestModelID:   "deepseek-v4-pro",
		Thinking:         "disabled",
		AcceptedModelIDs: []string{"deepseek-v4-pro"},
		Capability: Capability{
			// The published matrix lists vision as unsupported for V4 Pro, and the
			// API proves it the dangerous way: a 1600 px image added 5 prompt
			// tokens and the answer still described a picture it never saw
			// (measured 2026-10-09). It must never receive one.
			ImageInput:      false,
			ToolCalling:     true,
			ToolChoice:      true,
			JSONObject:      true,
			Temperature:     true,
			ContextTokens:   1_000_000,
			MaxOutputTokens: 384_000,
		},
		Price: PriceSchedule{
			Version:     "deepseek-v4-pro-2026-09-11",
			Currency:    "USD",
			Source:      priceSourceDeepSeek,
			Peak:        Rate{InputCached: 44_000, InputUncached: 1_320_000, Output: 3_960_000},
			OffPeak:     Rate{InputCached: 22_000, InputUncached: 660_000, Output: 1_980_000},
			PeakWindows: deepSeekPeakWindows(),
		},
		UnacceptedStatuses: []int{429},
		QueryCapability:    "none",
		CancelCapability:   "none",
		Enabled:            hasDeepSeek,
		DisabledReason:     disabled,
	}

	// Each model lists its deployments in priority order. A second vendor for
	// the same model is one more deployment appended to its list.
	models := []Model{
		{ModelKey: "deepseek-flash", DisplayName: "DeepSeek Flash", Capability: flash.Capability, ContextWindowTokens: defaultContextWindowTokens, Deployments: []string{flash.DeploymentKey}},
		{ModelKey: "deepseek-flash-thinking", DisplayName: "DeepSeek Flash（思考模式）", Capability: flashThinking.Capability, DefaultReasoningEffort: flashThinking.ReasoningEffort, ContextWindowTokens: defaultContextWindowTokens, Deployments: []string{flashThinking.DeploymentKey}},
		{ModelKey: "deepseek-v4-pro", DisplayName: "DeepSeek V4 Pro", Capability: pro.Capability, ContextWindowTokens: defaultContextWindowTokens, Deployments: []string{pro.DeploymentKey}},
	}
	deployments := []Deployment{flash, flashThinking, pro}
	gptModels, gptDeployments := aicodewithModels(credential)
	krill := krillDeployments(credential)
	for i := range gptModels {
		if d, ok := krill[gptModels[i].ModelKey]; ok {
			// Krill leads when configured; AiCodeWith stays the fallback.
			gptModels[i].Deployments = append([]string{d.DeploymentKey}, gptModels[i].Deployments...)
			gptDeployments = append(gptDeployments, d)
		}
	}
	claudeModels, claudeDeployments := aicodewithClaudeModels(credential)
	fourRouter := fourRouterClaudeDeployments(credential)
	for i := range claudeModels {
		if d, ok := fourRouter[claudeModels[i].ModelKey]; ok {
			// 4Router leads when configured; AiCodeWith stays the fallback.
			claudeModels[i].Deployments = append([]string{d.DeploymentKey}, claudeModels[i].Deployments...)
			claudeDeployments = append(claudeDeployments, d)
		}
	}
	geminiModels, geminiDeployments := aicodewithGeminiModels(credential)
	models = append(append(append(models, gptModels...), claudeModels...), geminiModels...)
	deployments = append(append(append(deployments, gptDeployments...), claudeDeployments...), geminiDeployments...)
	return NewRoutedCatalog(DefaultCatalogVersion, "USD", models, deployments)
}

// aicodewithModels are OpenAI's GPT-6 line, reached through the AiCodeWith
// relay. They speak the Responses protocol so their reasoning can come back on
// later turns; over chat completions it would be dropped between tool calls.
//
// Measured 2026-10-09 against the relay (TestLiveAICodeWith*): each model
// answers under exactly its own id; a 400 px image costs about 200 input
// tokens and is described correctly; sealed reasoning handed back on the next
// turn is accepted, three loops in a row; a turn takes 3–8 s at medium effort,
// well inside the two-minute transport bound. At medium a simple step often
// carries no reasoning at all, which is the model's choice, not a lost item.
func aicodewithModels(credential func(string) (string, bool)) ([]Model, []Deployment) {
	_, enabled := credential("AICODEWITH_API_KEY")
	disabled := ""
	if !enabled {
		disabled = "未配置 AICODEWITH_API_KEY"
	}
	deployment := func(id, priceVersion, priceSource string, rate Rate, efforts []string) Deployment {
		return Deployment{
			Provider:         ProviderOpenAIResponses,
			VendorKey:        "aicodewith",
			DeploymentKey:    "aicodewith/api/" + id,
			BaseURL:          "https://api.aicodewith.ai/v1",
			CredentialEnv:    "AICODEWITH_API_KEY",
			RequestModelID:   id,
			ReasoningEffort:  "medium",
			ReasoningContext: "all_turns",
			AcceptedModelIDs: []string{id},
			Capability: Capability{
				ImageInput:  true,
				ToolCalling: true,
				ToolChoice:  true,
				JSONObject:  true,
				// Reasoning models fix their own sampling.
				Temperature:      false,
				ContextTokens:    1_000_000,
				MaxOutputTokens:  128_000,
				ReasoningEfforts: efforts,
			},
			Price: PriceSchedule{
				Version:  priceVersion,
				Currency: "USD",
				Source:   priceSource,
				Peak:     rate,
				OffPeak:  rate,
			},
			// The relay documents no status as refused before processing.
			QueryCapability:  "none",
			CancelCapability: "none",
			Enabled:          enabled,
			DisabledReason:   disabled,
		}
	}
	// Empirically verified 2026-11-27 across both Krill and AiCodeWith:
	// gpt-6-sol accepts none..max (minimal is 400 on Krill); the other four
	// reject none and minimal with 400. All five reject ultra with 400.
	standardGPTEfforts := []string{"low", "medium", "high", "xhigh", "max"}
	gpt6SolEfforts := []string{"none", "low", "medium", "high", "xhigh", "max"}
	deployments := []Deployment{
		deployment("gpt-6.2-sol", "gpt-6.2-sol-upper-bound-2026-11-27", priceSourceOpenAI62, Rate{InputCached: 200_000, InputUncached: 5_000_000, Output: 15_000_000}, standardGPTEfforts),
		deployment("gpt-6.2-astra", "gpt-6.2-astra-upper-bound-2026-11-27", priceSourceOpenAI62, Rate{InputCached: 800_000, InputUncached: 20_000_000, Output: 60_000_000}, standardGPTEfforts),
		// The relay's everyday default: near Astra's capability at Sol's price.
		deployment("gpt-6.1-sol", "gpt-6.1-sol-2026-10-09", priceSourceOpenAI, Rate{InputCached: 100_000, InputUncached: 2_000_000, Output: 10_000_000}, standardGPTEfforts),
		deployment("gpt-6-sol", "gpt-6-sol-2026-10-09", priceSourceOpenAI, Rate{InputCached: 200_000, InputUncached: 2_000_000, Output: 10_000_000}, gpt6SolEfforts),
		deployment("gpt-6-astra", "gpt-6-astra-2026-10-09", priceSourceOpenAI, Rate{InputCached: 1_000_000, InputUncached: 10_000_000, Output: 50_000_000}, standardGPTEfforts),
	}
	names := []string{"GPT-6.2 Sol", "GPT-6.2 Astra", "GPT-6.1 Sol", "GPT-6 Sol", "GPT-6 Astra"}
	models := make([]Model, len(deployments))
	for i, d := range deployments {
		window := defaultContextWindowTokens
		if d.RequestModelID == "gpt-6.2-astra" {
			window = gpt62AstraContextWindowTokens
		}
		models[i] = Model{ModelKey: d.RequestModelID, DisplayName: names[i], Capability: d.Capability, DefaultReasoningEffort: d.ReasoningEffort, ContextWindowTokens: window, Deployments: []string{d.DeploymentKey}}
	}
	return models, deployments
}

// aicodewithClaudeModels are Anthropic's Claude 5.5 line, reached through the
// AiCodeWith relay over the Anthropic Messages protocol (its root URL, without
// /v1).
//
// Measured 2026-10-16 against the relay:
//   - Each model answers under exactly its own id, with signed thinking blocks
//     that are accepted when handed back on the next step of a tool loop.
//   - Thinking cannot be turned off on either model, so effort is fixed per
//     deployment, at medium like the GPT line. A forced tool_choice (any/tool)
//     is a 400, so the capability is refused before dispatch. The relay
//     ignored temperature, but the official API rejects it on these models.
//   - Automatic prompt caching works: the second call read the cached prefix.
//   - The relay mixes channels per request ("price first, automatic
//     fallback"): with its discount channel enabled, a converted channel
//     injected a Kiro identity prompt (our system prompt still won when it said
//     who the assistant is) and returned a non-standard usage shape; with the
//     discount channel off, official responses came back. The adapter reads
//     both shapes.
//
// Prices are the official rates. The uncached rate is the five-minute
// cache-write rate (1.25x input), because the adapter caches every request and
// the contract books cache writes as uncached input (see mapAnthropicUsage).
func aicodewithClaudeModels(credential func(string) (string, bool)) ([]Model, []Deployment) {
	_, enabled := credential("AICODEWITH_API_KEY")
	disabled := ""
	if !enabled {
		disabled = "未配置 AICODEWITH_API_KEY"
	}
	deployment := func(id string, rate Rate) Deployment {
		return Deployment{
			Provider:         ProviderAnthropicMessage,
			VendorKey:        "aicodewith",
			DeploymentKey:    "aicodewith/api/" + id,
			BaseURL:          "https://api.aicodewith.ai",
			CredentialEnv:    "AICODEWITH_API_KEY",
			RequestModelID:   id,
			ReasoningEffort:  "medium",
			AcceptedModelIDs: []string{id},
			Capability: Capability{
				ImageInput:  true,
				ToolCalling: true,
				ToolChoice:  false,
				// Messages has no json_object mode; asking for one would be
				// silently ignored.
				JSONObject:       false,
				Temperature:      false,
				ContextTokens:    1_000_000,
				MaxOutputTokens:  128_000,
				ReasoningEfforts: []string{"low", "medium", "high", "xhigh", "max"},
			},
			Price: PriceSchedule{
				Version:  id + "-2026-10-16",
				Currency: "USD",
				Source:   priceSourceAnthropic,
				Peak:     rate,
				OffPeak:  rate,
			},
			// The relay documents no status as refused before processing. One
			// limit key with the GPT line: it is one relay account.
			QueryCapability:  "none",
			CancelCapability: "none",
			Enabled:          enabled,
			DisabledReason:   disabled,
		}
	}
	deployments := []Deployment{
		// $4 / $20, cache reads $0.20, five-minute cache writes $5.
		deployment("claude-opus-5-5", Rate{InputCached: 200_000, InputUncached: 5_000_000, Output: 20_000_000}),
		// $2 / $10, cache reads $0.20, five-minute cache writes $2.50.
		deployment("claude-sonnet-5-5", Rate{InputCached: 200_000, InputUncached: 2_500_000, Output: 10_000_000}),
	}
	names := []string{"Claude Opus 5.5", "Claude Sonnet 5.5"}
	models := make([]Model, len(deployments))
	for i, d := range deployments {
		models[i] = Model{ModelKey: d.RequestModelID, DisplayName: names[i], Capability: d.Capability, DefaultReasoningEffort: d.ReasoningEffort, ContextWindowTokens: defaultContextWindowTokens, Deployments: []string{d.DeploymentKey}}
	}
	return models, deployments
}

// aicodewithGeminiModels are Google's Gemini 4 line, reached through the
// AiCodeWith relay over the native Google Gemini protocol
// (https://api.aicodewith.ai/gemini_cli/v1beta/models/{model}:generateContent
// and :streamGenerateContent?alt=sse).
//
// Verified 2026-12-01 against official Google Gemini 4 documentation and live
// AiCodeWith probes:
//   - Both models support thinkingLevel in {low, medium, high, xhigh} (default
//     medium in our catalog to match GPT-6 / Claude 5.5 latency expectations),
//     1,048,576 unified context tokens, and 65,536 synchronous max output tokens.
//   - temperature is silently ignored on Gemini 3.6+ models per official docs,
//     so Capability.Temperature stays false rather than silently dropping it.
//   - AiCodeWith's Gemini channels can answer gemini-4-hydrogen under either
//     "gemini-4-hydrogen" or "gemini-4-hydrogen-sonar".
//   - Thought signatures are sealed per deployment and replayed on later turns
//     so multi-step tool loops keep reasoning continuity.
func aicodewithGeminiModels(credential func(string) (string, bool)) ([]Model, []Deployment) {
	_, enabled := credential("AICODEWITH_API_KEY")
	disabled := ""
	if !enabled {
		disabled = "未配置 AICODEWITH_API_KEY"
	}
	efforts := []string{"low", "medium", "high", "xhigh"}
	deployment := func(id string, accepted []string, rate Rate) Deployment {
		return Deployment{
			Provider:         ProviderGoogleGemini,
			VendorKey:        "aicodewith",
			DeploymentKey:    "aicodewith/api/" + id,
			BaseURL:          "https://api.aicodewith.ai/gemini_cli",
			CredentialEnv:    "AICODEWITH_API_KEY",
			RequestModelID:   id,
			ReasoningEffort:  "medium",
			AcceptedModelIDs: accepted,
			Capability: Capability{
				ImageInput:  true,
				ToolCalling: true,
				ToolChoice:  true,
				// Verified 2026-12-01 against AiCodeWith /gemini_cli:
				// responseMimeType="application/json" hangs repeatedly on
				// gemini-4-neon (both unary and SSE) and is ignored on one
				// gemini-4-hydrogen channel when combined with tools. Keep the
				// adapter's JSON encoding intact for future direct deployments
				// while refusing json_object on this relay upfront.
				JSONObject:       false,
				Temperature:      false,
				ContextTokens:    1_048_576,
				MaxOutputTokens:  65_536,
				ReasoningEfforts: efforts,
			},
			Price: PriceSchedule{
				Version:  id + "-2026-12-01",
				Currency: "USD",
				Source:   priceSourceGemini,
				Peak:     rate,
				OffPeak:  rate,
			},
			// The relay documents no status as refused before processing.
			QueryCapability:  "none",
			CancelCapability: "none",
			Enabled:          enabled,
			DisabledReason:   disabled,
		}
	}
	deployments := []Deployment{
		// Official Standard: $1.50 / $7.50, implicit cache read $0.075 (no cache write fee).
		deployment("gemini-4-hydrogen", []string{"gemini-4-hydrogen", "gemini-4-hydrogen-sonar"}, Rate{InputCached: 75_000, InputUncached: 1_500_000, Output: 7_500_000}),
		// Official Standard: $3.00 / $15.00; cache read uses AiCodeWith's $0.30 upper bound.
		deployment("gemini-4-neon", []string{"gemini-4-neon"}, Rate{InputCached: 300_000, InputUncached: 3_000_000, Output: 15_000_000}),
	}
	names := []string{"Gemini 4 Hydrogen", "Gemini 4 Neon"}
	models := make([]Model, len(deployments))
	for i, d := range deployments {
		models[i] = Model{
			ModelKey:               d.RequestModelID,
			DisplayName:            names[i],
			Capability:             d.Capability,
			DefaultReasoningEffort: d.ReasoningEffort,
			ContextWindowTokens:    defaultContextWindowTokens,
			Deployments:            []string{d.DeploymentKey},
		}
	}
	return models, deployments
}
