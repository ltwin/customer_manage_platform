package subagent

import (
	"errors"
	"slices"
	"strings"
	"unicode/utf8"
)

// Request is the untrusted part of a delegation. Parent and child identity,
// provider, tools and capabilities are supplied by the host.
type Request struct {
	Agent      string   `json:"agent"`
	Task       string   `json:"task"`
	References []string `json:"references"`
	Skills     []string `json:"skills,omitempty"`
}

type Role[T any] struct {
	Description   string
	DefaultSkills []string
	AllowedSkills []string
	Execute       T
}

// Only trusted, installed documents can be selected. No recursive delegation,
// arbitrary paths, caller-supplied system instructions or implicit history.
type Registry[T any] struct {
	Roles  map[string]Role[T]
	Skills map[string]string
}

var ErrDenied = errors.New("invalid delegation or capability")

func (r Registry[T]) Resolve(q Request) (Role[T], []string, error) {
	role, ok := r.Roles[q.Agent]
	if !ok || strings.TrimSpace(q.Task) == "" || utf8.RuneCountInString(q.Task) > 280 || len(q.References) == 0 || len(q.References) > 4 {
		return role, nil, ErrDenied
	}
	for i, id := range q.References {
		if id == "" || len(id) > 128 || strings.TrimSpace(id) != id || slices.Contains(q.References[:i], id) {
			return role, nil, ErrDenied
		}
	}
	names := slices.Clone(role.DefaultSkills)
	if len(q.Skills) > 4 {
		return role, nil, ErrDenied
	}
	for _, name := range q.Skills {
		if !slices.Contains(role.AllowedSkills, name) {
			return role, nil, ErrDenied
		}
		if !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return role, nil, ErrDenied
	}
	for _, name := range names {
		if strings.TrimSpace(r.Skills[name]) == "" {
			return role, nil, ErrDenied
		}
	}
	return role, names, nil
}
