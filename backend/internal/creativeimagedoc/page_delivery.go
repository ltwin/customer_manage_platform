package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// deliveryInput is a server-generated recipe. Only an upload ID comes back;
// the page cannot change the revision, target, format or source preconditions.
type deliveryInput struct {
	TrialID       string               `json:"trial_id,omitempty"`
	Backdrop      string               `json:"backdrop,omitempty"`
	TrialLayers   []Layer              `json:"trial_layers,omitempty"`
	BrushFeatures []string             `json:"brush_features,omitempty"`
	Selection     *pageSharedSelection `json:"selection,omitempty"`
	inspectionOptions
	CanvasID  string               `json:"canvas_id"`
	NodeID    string               `json:"document_node_id"`
	Width     int                  `json:"width"`
	Height    int                  `json:"height"`
	Format    string               `json:"format"`
	View      string               `json:"view,omitempty"`
	LayerID   string               `json:"layer_id,omitempty"`
	Rect      *Bounds              `json:"rect,omitempty"`
	Mode      string               `json:"mode,omitempty"`
	Quality   *int                 `json:"quality,omitempty"`
	Matte     string               `json:"matte_color,omitempty"`
	Title     string               `json:"title,omitempty"`
	Source    string               `json:"source_node_id,omitempty"`
	Content   string               `json:"expected_source_content_revision_id,omitempty"`
	Data      creativeops.Revision `json:"expected_data_revision,omitempty"`
	Placement creativeops.Revision `json:"expected_placement_revision,omitempty"`
}

func preparePageDelivery(ctx context.Context, tx store.TxAccountScope, p PageRequest) (PagePlan, error) {
	var fields map[string]any
	if creativeops.Decode(p.Raw, &fields) != nil || !validAgentFields(fields, "") || fields["document_id"] != p.DocumentID || fields["based_on_revision"] != decimal(p.Base.Revision) {
		return PagePlan{}, creativeops.ErrValidation
	}
	d, err := reviewImage(ctx, p.Base)
	if err != nil {
		return PagePlan{}, err
	}
	in := deliveryInput{CanvasID: p.CanvasID, NodeID: p.NodeID}
	plan := PagePlan{Touched: slices.DeleteFunc(slices.Sorted(maps.Keys(p.Base.UnitRevs)), func(unit string) bool { return unit == MaterialUnit })}
	switch p.Kind {
	case "inspect_image":
		if err = in.inspect(d, p, fields); err != nil {
			return PagePlan{}, err
		}
		plan.RequiresPositioning = in.Grid || in.Measure
		if in.LayerID != "" {
			plan.Targets = []string{in.LayerID}
		}
	case "export_image":
		if len(d.Layers) == 0 {
			return PagePlan{}, creativeops.ErrValidation
		}
		if err = in.export(ctx, tx, d, p, &plan); err != nil {
			return PagePlan{}, err
		}
	default:
		return PagePlan{}, creativeops.ErrValidation
	}
	plan.Input, err = json.Marshal(in)
	return plan, err
}

func (in *deliveryInput) inspect(d DocumentState, p PageRequest, fields map[string]any) error {
	var args struct {
		inspectionOptions
		DocumentID string               `json:"document_id"`
		Revision   creativeops.Revision `json:"based_on_revision"`
		View       string               `json:"view"`
		LayerID    string               `json:"layer_id"`
		Rect       json.RawMessage      `json:"rect"`
		Space      json.RawMessage      `json:"coordinate_space"`
		Zoom       float64              `json:"zoom"`
	}
	args.Zoom, args.View = 1, "composite"
	if decodeFields(p.Raw, &args) != nil {
		return creativeops.Explain(creativeops.ErrValidation, "请按 inspect_image 参数定义传入 view、layer_id、rect、coordinate_space 和数值 zoom，省略不用的字段")
	}
	in.inspectionOptions = args.inspectionOptions
	if in.Align != nil {
		if !in.Align.inside(Bounds{Width: d.Canvas.Width, Height: d.Canvas.Height}, 0) {
			return creativeops.Explain(creativeops.ErrValidation, "align_to 需要画幅内的像素坐标 x、y")
		}
		in.Measure = true
	}
	if args.Zoom <= 0 {
		return creativeops.Explain(creativeops.ErrValidation, "zoom 必须大于 0，默认 1，回看图长边最多 2048 像素")
	}
	switch {
	case args.View == "selection":
		s := p.Selection
		if s == nil || s.DocumentID != p.DocumentID || p.Base.UnitRevs["canvas"] > s.Revision || p.Base.UnitRevs["layer:"+s.LayerID] > s.Revision {
			return creativeops.Explain(creativeops.ErrValidation, "请先用 get_image_selection 获取本轮当前画幅的精确选区")
		}
		if fields["layer_id"] != nil || in.Measure {
			return creativeops.Explain(creativeops.ErrValidation, "回看选区请省略 layer_id、measure 和 align_to")
		}
		in.Selection = &pageSharedSelection{s.ID, s.Usage, s.ManifestID, s.LayerID, s.Face}
	case args.View == "composite":
		if _, ok := fields["layer_id"]; ok {
			return creativeops.Explain(creativeops.ErrValidation, "回看合成图请省略 layer_id。单独查看图层或蒙版请用 layer 或 mask")
		}
	case !canInspectLayer(d, p.Scope, args.View, args.LayerID):
		return creativeops.Explain(creativeops.ErrValidation, "view 取 composite、selection、layer 或 mask。请先读取要回看的图层或蒙版并提供 layer_id，调整效果用 composite 查看")
	}
	rect, err := inspectRect(d.Canvas, fields)
	if err != nil {
		return err
	}
	scale := min(args.Zoom, 2048/float64(max(rect.Width, rect.Height)))
	in.Width = max(1, int(math.Round(float64(rect.Width)*scale)))
	in.Height = max(1, int(math.Round(float64(rect.Height)*scale)))
	in.View, in.LayerID, in.Rect, in.Format = args.View, args.LayerID, &rect, "png"
	return nil
}

func canInspectLayer(d DocumentState, scope agentScope, view, id string) bool {
	if !scope.layers[id] {
		return false
	}
	for _, l := range d.Layers {
		if l.ID == id {
			return view == "layer" && (l.Kind == "pixel" || l.Kind == "group") || view == "mask" && l.Mask != nil
		}
	}
	return false
}

func (in *deliveryInput) export(ctx context.Context, tx store.TxAccountScope, d DocumentState, p PageRequest, plan *PagePlan) error {
	var args struct {
		DocumentID string               `json:"document_id"`
		Revision   creativeops.Revision `json:"based_on_revision"`
		Format     string               `json:"format"`
		Mode       string               `json:"mode"`
		Title      string               `json:"title"`
		Quality    *int                 `json:"quality"`
		Matte      string               `json:"matte_color"`
		Source     string               `json:"source_node_id"`
	}
	if decodeFields(p.Raw, &args) != nil || utf8.RuneCountInString(args.Title) > 200 {
		return creativeops.ErrValidation
	}
	in.Width, in.Height = d.Canvas.Width, d.Canvas.Height
	in.Format, in.Quality, in.Matte, in.Mode = args.Format, args.Quality, args.Matte, args.Mode
	if in.Format == "jpeg" && !mattePattern.MatchString(in.Matte) {
		return creativeops.Explain(creativeops.ErrValidation, "请指定 JPEG 铺底色 matte_color（如 #FFFFFF），并等待摄影师确认")
	}
	if in.Quality != nil && (in.Format == "png" || *in.Quality < 1 || *in.Quality > 100) {
		return creativeops.Explain(creativeops.ErrValidation, "PNG 请省略 quality，JPEG 和 WebP 的 quality 须为 1 到 100 的整数")
	}
	if in.Format != "png" && in.Quality == nil {
		q := 90
		in.Quality = &q
	}
	if err := in.asExport(p, "").validateRecipe(); err != nil {
		return err
	}
	destination := "新增图片节点"
	switch args.Mode {
	case "writeback_source":
		if args.Title != "" || d.Origin == nil || args.Source == "" || d.Origin.NodeID != args.Source || d.Origin.CanvasID != in.CanvasID || p.Selection != nil && p.Selection.Usage == "limited" {
			return creativeops.ErrValidation
		}
		in.Source = args.Source
		var err error
		in.Content, in.Data, err = creativecanvas.FreezeImageWritebackInTx(ctx, tx, in.CanvasID, in.Source, p.DocumentID, d.Origin.RevisionID)
		if err != nil {
			return deliveryError(err)
		}
		destination = fmt.Sprintf("替换来源节点 %s（数据版本 %d）", in.Source, in.Data)
		plan.Targets = []string{in.Source}
	case "new_node":
		if args.Source != "" {
			return creativeops.ErrValidation
		}
		in.Title = strings.TrimSpace(args.Title)
		if in.Title == "" {
			in.Title = "导出图片"
		}
		destination += "「" + in.Title + "」"
		plan.Targets = []string{in.NodeID}
		if err := tx.QueryRow(ctx, "creative_nodes", "placement_revision", "canvas_id=$2 AND id=$3 AND document_id=$4", in.CanvasID, in.NodeID, p.DocumentID).Scan(&in.Placement); err != nil {
			return err
		}
	}
	if in.Format == "jpeg" || in.Source != "" {
		plan.Approval = fmt.Sprintf("%s，%d × %d，%s", destination, in.Width, in.Height, strings.ToUpper(in.Format))
		if in.Quality != nil {
			plan.Approval += fmt.Sprintf("，质量 %d", *in.Quality)
		}
		if in.Matte != "" {
			plan.Approval += "，透明区域铺底 " + in.Matte
		}
	}
	return nil
}

func (in *deliveryInput) asExport(p PageRequest, upload string) ExportInput {
	return ExportInput{DocumentID: p.DocumentID, CanvasID: in.CanvasID, NodeID: in.NodeID, Revision: creativeops.Revision(p.Base.Revision), UploadID: upload, Mode: in.Mode, Title: in.Title,
		Source: in.Source, ExpectedData: in.Data, ExpectedContent: in.Content, ImageExportParams: creativecanvas.ImageExportParams{Width: in.Width, Height: in.Height, Format: in.Format, Quality: in.Quality, Matte: in.Matte}}
}

func adoptPageDelivery(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, result json.RawMessage) (any, error) {
	var candidate struct {
		UploadID    string               `json:"upload_id"`
		Measurement *coverageMeasurement `json:"measurement,omitempty"`
	}
	var in deliveryInput
	if decodeFields(result, &candidate) != nil || candidate.UploadID == "" || json.Unmarshal(plan.Input, &in) != nil || in.CanvasID != p.CanvasID || in.NodeID != p.NodeID || p.Generation < 1 || p.JobID == "" {
		return nil, creativeops.ErrValidation
	}
	if !in.acceptMeasurement(candidate.Measurement) {
		return nil, creativeops.ErrValidation
	}
	exp := in.asExport(p, candidate.UploadID)
	target := exp.target()
	target.JobID, target.JobKind, target.Generation = p.JobID, p.Kind, p.Generation
	if p.Kind == "inspect_image" {
		staged, media, err := lockRender(ctx, tx, candidate.UploadID, target)
		if err != nil {
			return nil, deliveryError(err)
		}
		// Tool publication in this transaction takes the message reference.
		// Never update the editor's preview with an isolated layer or crop.
		if err = creativestaging.Consume(ctx, tx, staged, p.DocumentID, p.Base.Revision); err != nil {
			return nil, err
		}
		reply := map[string]any{"document_id": p.DocumentID, "rendered_revision": exp.Revision, "coordinate_space": "pixel", "rect": in.Rect, "width": in.Width, "height": in.Height, "content_revision_id": media.ID, "image_revision_id": media.ID}
		if in.TrialID != "" {
			original, err := lockTrial(ctx, tx, p.RunStep, in.TrialID)
			if err != nil {
				return nil, err
			}
			if original.Revision != p.Base.Revision {
				return nil, ErrResolutionStale
			}
			reply["trial_id"], reply["backdrop"] = in.TrialID, in.Backdrop
		}
		in.describeInspection(reply, candidate.Measurement)
		if in.View == "selection" {
			reply["legend"] = "红色覆盖选区外，未覆盖区域为选区内部，半透明过渡表示羽化。"
		}
		return reply, nil
	}
	if p.Kind != "export_image" {
		return nil, creativeops.ErrValidation
	}
	if in.Mode == "new_node" {
		ok, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND id=$3 AND document_id=$4 AND placement_revision=$5", in.CanvasID, in.NodeID, p.DocumentID, int64(in.Placement))
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, ErrResolutionStale
		}
	}
	out, err := exportInTx(ctx, tx, exp, p.JobID, target)
	if err != nil {
		if in.Format == "webp" && errors.Is(err, creativestaging.ErrUnavailable) {
			target.ExpectedMime = "image/png"
			if _, _, err = lockRender(ctx, tx, candidate.UploadID, target); err == nil {
				return nil, creativeops.Explain(creativeops.ErrValidation, "浏览器无法导出 WebP，实际生成的是 PNG。未写入画布，请确认后按 PNG 重新导出，写回来源需重新授权")
			}
		}
		return nil, deliveryError(err)
	}
	var placed creativecanvas.ImageExportPlaced
	if err = json.Unmarshal(out.Response, &placed); err != nil {
		return nil, err
	}
	reply := map[string]any{"node_id": placed.NodeID, "rendered_revision": exp.Revision, "content_revision_id": placed.RevisionID, "actual_format": in.Format}
	if in.Matte != "" {
		reply["matte_color"] = in.Matte
	}
	return reply, nil
}

func deliveryError(err error) error {
	switch {
	case errors.Is(err, creativecanvas.ErrVersionConflict), errors.Is(err, creativecanvas.ErrImageEditSourceChanged), errors.Is(err, creativecanvas.ErrNotFound):
		return creativeops.Explain(creativeops.ErrConflict, "来源图像或节点已改变，未覆盖。请重新查看或导出为新节点")
	case errors.Is(err, creativecanvas.ErrLimit):
		return creativeops.Explain(creativeops.ErrValidation, "画布节点数已达上限，未写入")
	case errors.Is(err, creativecontent.ErrUsageDenied), errors.Is(err, creativecontent.ErrNotFound), errors.Is(err, creativecontent.ErrMissingRoot):
		return creativeops.Explain(creativeops.ErrValidation, "图片已不可用或展示授权已失效")
	case errors.Is(err, creativestaging.ErrUnavailable):
		return creativeops.Explain(creativeops.ErrValidation, "候选图片已过期，或与本次请求不匹配")
	}
	return err
}
