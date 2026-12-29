//go:build shootdemo

package creativeagent

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// Ordinals refer to the confirmed order (including manually added shots).
// Use the same message and content_refs as the photographer saw. An empty
// target list means this image is available to the group, never mandatory.
type pickerScopes [][]int

func readPickerScopes(text string, count, shots int) (pickerScopes, error) {
	const start = "我选择了以下搜索结果\n参考范围\n"
	if !strings.HasPrefix(text, start) {
		return nil, nil
	} // Historical receipts.
	lines := strings.Split(strings.TrimPrefix(text, start), "\n")
	invalid := refuseTool("参考范围与分镜或图片顺序不一致，请重新选图。")
	if count == 0 || len(lines) < count {
		return nil, invalid
	}
	out := make(pickerScopes, count)
	for i, line := range lines[:count] {
		label, rest, ok := strings.Cut(line, " · ")
		if !ok || label != fmt.Sprintf("图片 %d", i+1) {
			return nil, invalid
		}
		scope, _, _ := strings.Cut(rest, " · ")
		if scope == "整组通用" {
			continue
		}
		nums, ok := strings.CutPrefix(scope, "仅第 ")
		if !ok || !strings.HasSuffix(nums, " 镜") {
			return nil, invalid
		}
		for _, token := range strings.Split(strings.TrimSuffix(nums, " 镜"), "、") {
			n, err := strconv.Atoi(token)
			if err != nil || n < 1 || n > shots || token != fmt.Sprintf("%02d", n) || slices.Contains(out[i], n) {
				return nil, invalid
			}
			out[i] = append(out[i], n)
		}
	}
	return out, nil
}

func (scopes pickerScopes) check(index int, s directionShot) error {
	for _, n := range s.PickNumbers {
		if n < 1 || n > len(scopes) {
			return refuseTool("请核对第 %d 镜的来信图片序号。", index)
		}
		if len(scopes[n-1]) > 0 && !slices.Contains(scopes[n-1], index) {
			return refuseTool("图片 %d 未指定给第 %d 镜，不能跨镜引用。没有适用图时用 no_match 并省略 pick_numbers。", n, index)
		}
	}
	for i, targets := range scopes {
		if slices.Contains(targets, index) && !slices.Contains(s.PickNumbers, i+1) {
			return refuseTool("创作者为第 %d 镜指定了图片 %d，请纳入该镜并说明如何借鉴。", index, i+1)
		}
	}
	if len(s.PickNumbers) > 0 && s.Basis != "provided" || len(s.PickNumbers) == 0 && s.Basis != "no_match" {
		return refuseTool("第 %d 镜引用所选图时用 provided，未采用时用 no_match 且不填图号。", index)
	}
	return nil
}
