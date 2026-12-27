package subagent

import (
	"slices"
	"testing"
)

func TestRegistry(t *testing.T) {
	r := Registry[int]{Roles: map[string]Role[int]{
		"specialist": {DefaultSkills: []string{"extract"}, AllowedSkills: []string{"extract", "compare"}},
		"general":    {AllowedSkills: []string{"compare", "missing"}},
	}, Skills: map[string]string{"extract": "A", "compare": "B", "private": "C"}}
	req := Request{Agent: "specialist", Task: "check", References: []string{"one"}, Skills: []string{"compare", "extract"}}
	if _, s, e := r.Resolve(req); e != nil || !slices.Equal(s, []string{"extract", "compare"}) {
		t.Fatal(s, e)
	}
	req.Agent = "general"
	for _, name := range []string{"private", "missing", "extract", "../compare"} {
		req.Skills = []string{name}
		if _, _, e := r.Resolve(req); e == nil {
			t.Fatal(name)
		}
	}
	req.Skills = []string{"compare"}
	if _, _, e := r.Resolve(req); e != nil {
		t.Fatal(e)
	}
	req.Agent = "bad"
	if _, _, e := r.Resolve(req); e == nil {
		t.Fatal("unregistered")
	}
}
