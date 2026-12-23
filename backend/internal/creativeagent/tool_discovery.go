package creativeagent

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const unavailableReply = `{"success":false,"effect":"none","code":"creative_tool_refused","message":"本次无法使用该工具。请核对工具名，或用 search_tools 查找当前可用操作。"}`
const searchToolsTool = "search_tools"
const discoveryPageSize = 8

var discoveryName = regexp.MustCompile("^[a-z_][a-z_0-9]{0,63}$")

func searchToolsInfo() *schema.ToolInfo {
	return &schema.ToolInfo{Name: searchToolsTool, Desc: "查找可用的创作工具，不执行。命中后下一步直接提供参数定义。找方法用 search_skills，找素材用 search_assets。空参数浏览，每页最多 8 项。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"query":  {Type: schema.String, Desc: "中英文用途、别名或工具名，最多 128 字"},
		"names":  {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "按顺序查找 1 至 8 个不同的工具名，单独使用"},
		"domain": {Type: schema.String, Desc: "可选领域 canvas、image、scene、asset、web、skill、run"},
		"cursor": {Type: schema.String, Desc: "上页 next_cursor，保持检索条件不变，首查省略"},
	})}
}

type toolQuery struct {
	Query  string   `json:"query"`
	Domain string   `json:"domain"`
	Names  []string `json:"names"`
	Cursor string   `json:"cursor"`
}
type toolMatch struct {
	Name        string `json:"name"`
	Version     int    `json:"version"`
	Title       string `json:"title"`
	Domain      string `json:"domain"`
	Description string `json:"description"`
	Effect      string `json:"effect"`
}
type toolPage struct {
	Matches     []toolMatch `json:"matches"`
	Unavailable []string    `json:"unavailable"`
	NextCursor  string      `json:"next_cursor"`
}
type toolInputError struct{ field string }

func (e *toolInputError) PublicMessage() string {
	return "参数不符合工具说明，请核对 " + e.field
}
func (e *toolInputError) Unwrap() error { return errToolArguments }
func (e *toolInputError) Error() string { return "invalid tool argument: " + e.field }
func parseToolQuery(raw string) (toolQuery, error) {
	var q toolQuery
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &fields) != nil || fields == nil {
		return q, &toolInputError{"arguments"}
	}
	for k, v := range fields {
		switch k {
		case "query", "names", "domain", "cursor":
		default:
			return q, &toolInputError{"arguments"}
		}
		if string(v) == "null" {
			return q, &toolInputError{k}
		}
	}
	if err := strictArguments(raw, &q); err != nil {
		return q, err
	}
	q.Query = strings.TrimSpace(q.Query)
	if utf8.RuneCountInString(q.Query) > 128 {
		return q, &toolInputError{"query"}
	}
	if fields["domain"] != nil && (strings.TrimSpace(q.Domain) == "" || utf8.RuneCountInString(q.Domain) > 64) {
		return q, &toolInputError{"domain"}
	}
	if fields["cursor"] != nil && strings.TrimSpace(q.Cursor) == "" {
		return q, &toolInputError{"cursor"}
	}
	if fields["names"] != nil {
		if q.Query != "" || q.Domain != "" || q.Cursor != "" {
			return q, creativeops.Explain(&toolInputError{"names"}, "names 参数有误。已知工具名时只传 names，删除 domain、query 和 cursor。按用途查找时去掉 names")
		}
		if len(q.Names) < 1 || len(q.Names) > discoveryPageSize {
			return q, creativeops.Explain(&toolInputError{"names"}, "names 参数有误。需要 1–8 个工具名")
		}
		seen := map[string]bool{}
		for _, k := range q.Names {
			if seen[k] {
				return q, creativeops.Explain(&toolInputError{"names"}, "names 参数有误。请去掉重复项")
			}
			if !discoveryName.MatchString(k) {
				return q, creativeops.Explain(&toolInputError{"names"}, "names 参数有误。请使用英文工具标识。用中文描述时改传 query")
			}
			seen[k] = true
		}
	}
	return q, nil
}

func matchEntry(e ToolEntry, desc string) toolMatch {
	return toolMatch{e.Key, e.Version, e.DisplayName, toolDomain(e.Key), desc, e.EffectClass}
}

// Restrictions come first, so they survive even an exact lookup of eight
// entries. Reserve room for the envelope, worst-case escaped text and cursor.
func toolRestriction(name string, library bool) string {
	if name == searchAssetsTool {
		if library {
			return "可查账号库或内置资源。"
		}
		return "仅内置资源，指定 source=builtin。"
	}
	if name == readAssetTool && !library {
		return "仅内置资源和可读引用。"
	}
	if name == renderViewTool || name == inspectImageTool {
		return "需要图像输入和对应页面。"
	}
	if name == generateNodeTool {
		return "生成消耗额度。"
	}
	return ""
}
func validDiscoveryEntry(e ToolEntry) bool {
	if !discoveryName.MatchString(e.Key) || strings.TrimSpace(e.DisplayName) == "" || e.EffectClass == "" {
		return false
	}
	m := matchEntry(e, toolRestriction(e.Key, false)+"…")
	raw, err := json.Marshal(m)
	return err == nil && len(raw) <= (inlineResultBytes-256)/discoveryPageSize
}

func (h *runtimeHandler) searchTools(ctx context.Context, raw string) (string, error) {
	q, err := parseToolQuery(raw)
	if err != nil {
		return "", err
	}
	var available []toolMatch
	open := h.isLibraryEnabled()
	for _, d := range h.service.toolDefinitions() {
		if d.internal || !d.supported(h) || d.library && !open {
			continue
		}
		info, err := d.bind(h).Info(ctx)
		if err != nil {
			return "", err
		}
		available = append(available, matchEntry(d.entry, toolRestriction(d.entry.Key, open)+info.Desc))
	}
	return discoverPage(h.held.RunID, q, available)
}

// Han bigrams overlap across word boundaries. Matching the individual terms
// works for mixed Chinese / Latin phrases without a segmentation service.
func discoveryTerms(query string) []string {
	var out []string
	add := func(word string) {
		if !slices.Contains(out, word) {
			out = append(out, word)
		}
	}
	for _, word := range strings.FieldsFunc(query, func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsDigit(c) }) {
		var start int
		var prev rune
		for i, r := range word {
			if !unicode.Is(unicode.Han, r) {
				prev = 0
				continue
			}
			if i > start {
				add(word[start:i])
			}
			if prev != 0 {
				add(string([]rune{prev, r}))
			}
			prev = r
			start = i + utf8.RuneLen(r)
		}
		if start < len(word) {
			add(word[start:])
		}
	}
	if len(out) == 0 && query != "" {
		add(query)
	}
	return out
}
func rankTools(q toolQuery, available []toolMatch) []toolMatch {
	type ranked struct {
		m          toolMatch
		tier, hits int
	}
	query := strings.ToLower(q.Query)
	terms := discoveryTerms(query)
	var candidates []ranked
	for _, m := range available {
		if q.Domain != "" && q.Domain != m.Domain {
			continue
		}
		r := ranked{m: m}
		aliases := discoveryAliases[m.Name]
		switch {
		case query == "":
		case query == m.Name || query == strings.ToLower(m.Title):
			r.tier = 3
		case slices.Contains(strings.Fields(aliases), query):
			r.tier = 2
		default:
			body := strings.ToLower(m.Title + " " + m.Name + " " + m.Description)
			for _, term := range terms {
				if strings.Contains(aliases, term) {
					r.tier = 1
					r.hits++
				} else if strings.Contains(body, term) {
					r.hits++
				}
			}
			if r.hits == 0 {
				continue
			}
		}
		candidates = append(candidates, r)
	}
	slices.SortFunc(candidates, func(a, b ranked) int {
		if a.tier != b.tier {
			return b.tier - a.tier
		}
		if a.hits != b.hits {
			return b.hits - a.hits
		}
		return strings.Compare(a.m.Name, b.m.Name)
	})
	out := make([]toolMatch, len(candidates))
	for i, c := range candidates {
		out[i] = c.m
	}
	return out
}

func discoverPage(run string, q toolQuery, available []toolMatch) (string, error) {
	p := toolPage{Matches: []toolMatch{}, Unavailable: []string{}}
	if len(q.Names) > 0 {
		for _, k := range q.Names {
			i := slices.IndexFunc(available, func(m toolMatch) bool { return m.Name == k })
			if i < 0 {
				p.Unavailable = append(p.Unavailable, k)
			} else {
				p.Matches = append(p.Matches, available[i])
			}
		}
		return encodeToolPage(p)
	}
	ranked := rankTools(q, available)
	start := 0
	if q.Cursor != "" || len(ranked) > discoveryPageSize {
		// Digest the entire eligible catalog, including changes outside this page.
		slices.SortFunc(available, func(a, b toolMatch) int { return strings.Compare(a.Name, b.Name) })
		data, _ := json.Marshal([]any{run, q.Query, q.Domain, available})
		prefix := digestBytes(data) + "."
		if q.Cursor != "" {
			n, err := strconv.Atoi(strings.TrimPrefix(q.Cursor, prefix))
			if err != nil || n <= 0 || n >= len(ranked) || n%discoveryPageSize != 0 || q.Cursor != prefix+strconv.Itoa(n) {
				return "", refuseTool("目录或检索条件已变，请从首页重新查找。")
			}
			start = n
		}
		if end := start + discoveryPageSize; end < len(ranked) {
			p.NextCursor = prefix + strconv.Itoa(end)
		}
	}
	p.Matches = ranked[start:min(start+discoveryPageSize, len(ranked))]
	return encodeToolPage(p)
}

func encodeToolPage(p toolPage) (string, error) {
	// Fit by encoded bytes, not rune count: even a single '<' may take six.
	// Registered minima guarantee that a page of eight always fits.
	for {
		b, err := json.Marshal(p)
		if err != nil {
			return "", err
		}
		if len(b) <= inlineResultBytes {
			return string(b), nil
		}
		longest, size := -1, 0
		for i, m := range p.Matches {
			floor := toolRestriction(m.Name, false)
			if !strings.HasPrefix(m.Description, floor) {
				floor = toolRestriction(m.Name, true)
			}
			if n := len(m.Description) - len(floor); n > size && n > len("…") {
				longest, size = i, n
			}
		}
		if longest < 0 {
			return "", ErrLimit
		}
		m := &p.Matches[longest]
		m.Description = utf8Prefix(m.Description, len(m.Description)-max(4, size/2)) + "…"
	}
}
