package llmgateway

// Krill's channel tutorial and signed-in pricing table, read 2026-10-10.
// The public landing page quotes different rates; use the channel table.
const priceSourceKrill = "https://www.krill-code.com/app/pricing (Openai 官渠, Standard, read 2026-10-10; conservative undiscounted upper bound including long context and cache writes)"

// priceSourceKrill62 records the conservative undiscounted upper-bound rates
// for GPT-6.2 over Krill's OpenAI channel, aligned with official OpenAI API
// pricing read 2026-11-27 (default context window is 256K <= 272K).
const priceSourceKrill62 = "https://www.krill-code.com/app/pricing (Openai 官渠, Standard, aligned with official OpenAI GPT-6.2 pricing read 2026-11-27; conservative undiscounted upper bound including cache writes)"

// krillDeployments returns Krill's channel deployment keyed by the catalog model
// key it serves. The key is named rather than inferred from the vendor's
// request id, so renaming either side cannot silently drop Krill from a route.
func krillDeployments(credential func(string) (string, bool)) map[string]Deployment {
	_, enabled := credential("KRILL_AI_API_KEY")
	disabled := ""
	if !enabled {
		// Krill heads the route, so this is what the model list shows when
		// neither vendor is configured; either key makes the model usable.
		disabled = "未配置 KRILL_AI_API_KEY 或 AICODEWITH_API_KEY"
	}
	models := []struct {
		modelKey     string
		id           string
		priceVersion string
		priceSource  string
		rate         Rate
	}{
		// GPT-6.2 Sol matches GPT-6.1 Sol's official rates; keep the same >272K
		// conservative bound. GPT-6.2 Astra uses the <=272K 30-minute cache-write
		// upper bound (1.25x input) like GPT-6 Astra because the built-in window
		// is 256K and a >272K bound would exceed the 20 USD default monthly limit
		// on the first-turn reservation hold.
		{modelKey: "gpt-6.2-sol", id: "gpt-6.2-sol", priceVersion: "krill-gpt-6.2-sol-upper-bound-2026-11-27", priceSource: priceSourceKrill62, rate: Rate{InputCached: 400_000, InputUncached: 5_000_000, Output: 15_000_000}},
		{modelKey: "gpt-6.2-astra", id: "gpt-6.2-astra", priceVersion: "krill-gpt-6.2-astra-upper-bound-2026-11-27", priceSource: priceSourceKrill62, rate: Rate{InputCached: 800_000, InputUncached: 10_000_000, Output: 40_000_000}},
		// Use the >272K tier throughout. Uncached input includes cache writes,
		// so reserve at the larger cache-write rate, without the 0.15 discount.
		{modelKey: "gpt-6.1-sol", id: "gpt-6.1-sol", priceVersion: "krill-gpt-6.1-sol-upper-bound-2026-10-10", priceSource: priceSourceKrill, rate: Rate{InputCached: 400_000, InputUncached: 5_000_000, Output: 15_000_000}},
		{modelKey: "gpt-6-sol", id: "gpt-6-sol", priceVersion: "krill-gpt-6-sol-upper-bound-2026-10-10", priceSource: priceSourceKrill, rate: Rate{InputCached: 800_000, InputUncached: 5_000_000, Output: 15_000_000}},
		{modelKey: "gpt-6-astra", id: "gpt-6-astra", priceVersion: "krill-gpt-6-astra-upper-bound-2026-10-10", priceSource: priceSourceKrill, rate: Rate{InputCached: 2_000_000, InputUncached: 12_500_000, Output: 50_000_000}},
	}
	deployments := make(map[string]Deployment, len(models))
	for _, m := range models {
		deployments[m.modelKey] = Deployment{
			Provider: ProviderOpenAIResponses, VendorKey: "krill-ai",
			DeploymentKey: "krill-ai/codex/" + m.id,
			BaseURL:       "https://api.kbsfdxc.net/backend-api/codex", CredentialEnv: "KRILL_AI_API_KEY",
			RequestModelID: m.id, AcceptedModelIDs: []string{m.id}, ReasoningEffort: "medium",
			Capability: Capability{
				ImageInput: true, ToolCalling: true, ToolChoice: true, JSONObject: true,
				ContextTokens: 1_000_000, MaxOutputTokens: 128_000,
			},
			Price: PriceSchedule{
				Version: m.priceVersion, Currency: "USD",
				Source: m.priceSource, Peak: m.rate, OffPeak: m.rate,
			},
			// No documented evidence of pre-processing refusal, query or cancel.
			QueryCapability: "none", CancelCapability: "none",
			Enabled: enabled, DisabledReason: disabled,
		}
	}
	return deployments
}
