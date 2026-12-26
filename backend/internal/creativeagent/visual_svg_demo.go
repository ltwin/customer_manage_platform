//go:build shootdemo

package creativeagent

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
)

const svgNS = "http://www.w3.org/2000/svg"

var (
	svgElements   = fieldSet("svg g defs path circle ellipse rect line polyline polygon text tspan title desc linearGradient radialGradient stop clipPath marker")
	svgAttributes = fieldSet("id viewBox x y dx dy width height rx ry cx cy r fx fy x1 x2 y1 y2 d points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity fill-opacity stroke-opacity fill-rule clip-rule transform font-family font-size font-weight text-anchor dominant-baseline letter-spacing gradientTransform gradientUnits spreadMethod offset stop-color stop-opacity clip-path preserveAspectRatio orient refX refY markerWidth markerHeight markerUnits marker-start marker-end")
	svgValues     = regexp.MustCompile(`^[a-zA-Z0-9 #,._+%()\t\r\n-]+$`)
	svgID         = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$`)
	svgPaint      = regexp.MustCompile(`^(#[a-fA-F0-9]{3,8}|[A-Za-z]+|rgba?\([0-9., %]+\)|hsla?\([0-9., %]+\))$`)
	svgLocal      = regexp.MustCompile(`^url\(#([A-Za-z_][A-Za-z0-9_.-]*)\)$`)
)

func fieldSet(s string) map[string]bool {
	m := map[string]bool{}
	for _, k := range strings.Fields(s) {
		m[k] = true
	}
	return m
}

func svgBox(s string) bool {
	fields := strings.Fields(strings.ReplaceAll(s, ",", " "))
	if len(fields) != 4 {
		return false
	}
	var wh [2]float64
	for i, f := range fields {
		v, err := strconv.ParseFloat(f, 64)
		if err != nil || math.IsNaN(v) || math.Abs(v) > 8192 {
			return false
		}
		if i >= 2 {
			if v < 1 {
				return false
			}
			wh[i-2] = v
		}
	}
	return wh[0] <= wh[1]*12 && wh[1] <= wh[0]*12
}

func svgAttr(k, v string, ids map[string]string, tag string) bool {
	if !svgAttributes[k] || !svgValues.MatchString(v) {
		return false
	}
	if k == "id" {
		if !svgID.MatchString(v) || ids[v] != "" {
			return false
		}
		ids[v] = tag
	}
	switch k {
	case "marker-start", "marker-end":
		return (tag == "line" || tag == "path" || tag == "polyline") && svgLocal.MatchString(v)
	case "markerWidth", "markerHeight":
		n, err := strconv.ParseFloat(v, 64)
		return err == nil && n > 0 && n <= 128
	case "clip-path":
		return svgLocal.MatchString(v)
	case "stroke", "fill", "stop-color":
		return svgPaint.MatchString(v) || svgLocal.MatchString(v)
	case "width", "height":
		if tag == "svg" {
			if v == "100%" {
				return true
			}
			n, err := strconv.ParseFloat(strings.TrimSuffix(v, "px"), 64)
			return err == nil && n > 0 && n <= 8192
		}
	}
	return !strings.Contains(strings.ToLower(v), "url(")
}

// Decode XML, then write a single fresh SVG tree. Never forward input markup,
// styles, links, entities, embedding, executable attributes or nested documents.
func cleanVisual(raw string) (string, error) {
	bad := fmt.Errorf("请给完整的静态 SVG 和有效 viewBox，最多 32 KiB、600 个图元")
	if len(raw) > 32<<10 {
		return "", bad
	}
	d := xml.NewDecoder(strings.NewReader(raw))
	var buf bytes.Buffer
	out := xml.NewEncoder(&buf)
	depth, count, clips := 0, 0, 0
	var stack []string
	ids, refs := map[string]string{}, map[string]string{}
	painted := false
	for {
		tok, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", bad
		}
		switch t := tok.(type) {
		case xml.StartElement:
			name := t.Name.Local
			if (depth == 0 && (count > 0 || name != "svg")) || (depth > 0 && name == "svg") || depth >= 20 || count >= 600 || len(t.Attr) > 42 {
				return "", bad
			}
			if !svgElements[name] || (t.Name.Space != "" && t.Name.Space != svgNS) {
				return "", fmt.Errorf("不支持 SVG 元素 %s，请用基本图形、文字、渐变和分组", excerpt(name, 32))
			}
			if name == "clipPath" || name == "marker" {
				clips++
				if clips > 1 {
					return "", bad
				}
			}
			if clips == 0 && !containsDef(stack) && fieldIsShape(name) {
				painted = true
			}
			node := xml.StartElement{Name: xml.Name{Local: name}}
			used := map[string]bool{}
			if depth == 0 {
				node.Attr = append(node.Attr, xml.Attr{Name: xml.Name{Local: "xmlns"}, Value: svgNS})
			}
			for _, a := range t.Attr {
				k, v := a.Name.Local, strings.TrimSpace(a.Value)
				if a.Name.Space != "" || used[k] {
					return "", bad
				}
				used[k] = true
				if k == "xmlns" && v == svgNS && depth == 0 {
					continue
				}
				if !svgAttr(k, v, ids, name) {
					return "", fmt.Errorf("请删除不支持的 SVG 属性或修正其值（%s），颜色用十六进制，禁止 style、事件和外链", excerpt(k, 32))
				}
				if k == "viewBox" && !svgBox(v) {
					return "", bad
				}
				if m := svgLocal.FindStringSubmatch(v); m != nil {
					if (k == "clip-path" || strings.HasPrefix(k, "marker-")) && (clips > 0 || name == "defs" || name == "svg" || containsDef(stack)) {
						return "", bad
					}
					kind := "paint"
					if strings.HasPrefix(k, "marker-") {
						kind = "marker"
					}
					if k == "clip-path" {
						kind = "clipPath"
					}
					if prev := refs[m[1]]; prev != "" && prev != kind {
						return "", bad
					}
					refs[m[1]] = kind
				}
				if depth == 0 && (k == "width" || k == "height") {
					continue
				}
				node.Attr = append(node.Attr, xml.Attr{Name: xml.Name{Local: k}, Value: v})
			}
			if depth == 0 && !used["viewBox"] {
				return "", bad
			}
			if err = out.EncodeToken(node); err != nil {
				return "", bad
			}
			stack = append(stack, name)
			depth++
			count++
		case xml.EndElement:
			if depth == 0 {
				return "", bad
			}
			if t.Name.Local == "clipPath" || t.Name.Local == "marker" {
				clips--
			}
			depth--
			stack = stack[:depth]
			if err = out.EncodeToken(xml.EndElement{Name: xml.Name{Local: t.Name.Local}}); err != nil {
				return "", bad
			}
		case xml.CharData:
			if strings.TrimSpace(string(t)) == "" {
				continue
			}
			if depth == 0 {
				return "", bad
			}
			switch stack[depth-1] {
			case "text", "tspan", "title", "desc":
			default:
				return "", bad
			}
			if err = out.EncodeToken(t); err != nil {
				return "", bad
			}
		case xml.Comment:
			continue
		default:
			return "", bad
		}
	}
	if !painted || depth != 0 || out.Flush() != nil || buf.Len() > 32<<10 {
		return "", bad
	}
	for key, k := range refs {
		if k != "paint" {
			if ids[key] != k {
				return "", bad
			}
		} else if ids[key] != "linearGradient" && ids[key] != "radialGradient" {
			return "", bad
		}
	}
	return buf.String(), nil
}
func fieldIsShape(s string) bool {
	switch s {
	case "path", "line", "polyline", "polygon", "circle", "ellipse", "rect", "text":
		return true
	}
	return false
}
func containsDef(stack []string) bool {
	for _, v := range stack {
		if v == "defs" {
			return true
		}
	}
	return false
}

var betweenVisualElements = regexp.MustCompile(`>[ \r\n\t]+<`)

// The canonical tree has no indentation between tags. A model often copies a
// full element pair with a new line. Never approximate paths or multiple hits.
func matchingFragment(source, before string) string {
	if before == "" {
		return ""
	}
	if strings.Count(source, before) == 1 {
		return before
	}
	normalized := betweenVisualElements.ReplaceAllString(before, "><")
	if strings.Count(source, normalized) == 1 {
		return normalized
	}
	return ""
}
