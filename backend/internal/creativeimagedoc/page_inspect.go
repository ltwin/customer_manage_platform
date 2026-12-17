package creativeimagedoc

import (
	"encoding/json"
	"math/big"
	"strconv"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// InspectRectError only carries dimensions from an authorized document read.
type InspectRectError struct {
	Width, Height int
	Reason        string
}

func (e *InspectRectError) Error() string { return e.Reason }
func (e *InspectRectError) Unwrap() error { return creativeops.ErrValidation }

// Keep exact decimal edges until the final outward rounding. For example,
// a binary approximation of (0.1 + 0.2) * 100 could include column 31.
func inspectNumber(value any) (*big.Rat, bool) {
	n, ok := value.(json.Number)
	if !ok || len(n) > 64 {
		return nil, false
	}
	s := n.String()
	// Bound exponent expansion before passing untrusted JSON to math/big.
	if i := strings.IndexAny(s, "eE"); i >= 0 {
		if _, err := strconv.ParseInt(s[i+1:], 10, 8); err != nil {
			return nil, false
		}
	}
	return new(big.Rat).SetString(s)
}

func inspectRect(c Canvas, fields map[string]any) (Bounds, error) {
	invalid := func(reason string) (Bounds, error) { return Bounds{}, &InspectRectError{c.Width, c.Height, reason} }
	space, explicit := fields["coordinate_space"]
	if explicit && space != "pixel" && space != "normalized" {
		return invalid("coordinate_space 仅支持 pixel（整数像素）或 normalized（0 到 1 的画幅比例）")
	}
	raw, provided := fields["rect"]
	if !provided {
		return Bounds{Width: c.Width, Height: c.Height}, nil
	}
	rect, ok := raw.(map[string]any)
	if !ok || len(rect) != 4 {
		return invalid("rect 必须且只能包含 x、y、width、height 四个数字")
	}
	var values [4]*big.Rat
	normalized := space == "normalized"
	for i, k := range []string{"x", "y", "width", "height"} {
		v, ok := inspectNumber(rect[k])
		if !ok {
			return invalid("rect." + k + " 必须是有效数字")
		}
		if !v.IsInt() {
			if space == "pixel" {
				return invalid("pixel 需要整数像素。使用画幅比例时请指定 coordinate_space 为 normalized")
			}
			normalized = true
		}
		values[i] = v
	}
	x, w, okX := inspectAxis(values[0], values[2], c.Width, normalized)
	y, h, okY := inspectAxis(values[1], values[3], c.Height, normalized)
	if !okX || !okY {
		if normalized {
			return invalid("比例坐标从左上角开始，x、y 非负，宽高为正，x+width、y+height 均不能超过 1。请勿混用像素和比例")
		}
		return invalid("像素矩形必须在画幅内，x、y 非负，宽高为正。用比例表示整幅时请指定 normalized")
	}
	return Bounds{X: x, Y: y, Width: w, Height: h}, nil
}

func inspectAxis(start, size *big.Rat, extent int, normalized bool) (int, int, bool) {
	if start.Sign() < 0 || size.Sign() <= 0 {
		return 0, 0, false
	}
	limit := big.NewRat(int64(extent), 1)
	end := new(big.Rat).Add(start, size)
	if normalized {
		start = new(big.Rat).Mul(start, limit)
		end.Mul(end, limit)
	}
	if end.Cmp(limit) > 0 {
		return 0, 0, false
	}
	floor := func(r *big.Rat) int { return int(new(big.Int).Quo(r.Num(), r.Denom()).Int64()) }
	left, right := floor(start), floor(end)
	if !end.IsInt() {
		right++
	}
	return left, right - left, true
}
