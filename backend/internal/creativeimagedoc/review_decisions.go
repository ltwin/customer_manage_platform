package creativeimagedoc

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type reviewInput struct {
	Doc       string               `json:"document_id"`
	ID        string               `json:"resolution_id"`
	At        creativeops.Revision `json:"at_revision"`
	Action    string               `json:"action"`
	Run       string               `json:"run_id,omitempty"`
	Region    string               `json:"region_input_id,omitempty"`
	Strategy  string               `json:"strategy,omitempty"`
	Candidate json.RawMessage      `json:"candidate_root_id,omitempty"`
}

type reviewedWrite struct {
	reviewInput
	Root, RegionRoot, Operation, Agent string
}

func (w *reviewedWrite) withCandidate() bool {
	return w.Action == "manual" || (w.Action == "delegate" && w.Strategy == "apply_proposal" && w.Candidate != nil)
}

func (w *reviewedWrite) validate() error {
	if w.At < 1 || w.ID == "" || w.Doc == "" || !slices.Contains([]string{"propose", "delegate", "revoke", "manual", "apply_proposal", "keep_current", "save_copy"}, w.Action) {
		return creativeops.ErrValidation
	}
	if w.Action == "delegate" {
		if w.Run == "" || w.Region == "" || !slices.Contains([]string{"apply_proposal", "keep_current"}, w.Strategy) {
			return creativeops.ErrValidation
		}
	} else if w.Run != "" || w.Strategy != "" {
		return creativeops.ErrValidation
	}
	if w.Agent != "" && w.Action == "keep_current" && w.Region != "" && w.Candidate == nil {
		return nil
	}
	if w.withCandidate() {
		if string(w.Candidate) != "null" && (json.Unmarshal(w.Candidate, &w.Root) != nil || !rootID.MatchString(w.Root)) {
			return creativeops.ErrValidation
		}
	} else if w.Candidate != nil || w.Region != "" && w.Action != "delegate" {
		return creativeops.ErrValidation
	}
	return nil
}

func (w *reviewedWrite) allowed(r reviewRecord) error {
	if int64(w.At) != r.At {
		return ErrResolutionStale
	}
	if w.Agent != "" {
		matches := w.Action == "manual" && r.Strategy == "apply_proposal" || w.Action == "keep_current" && r.Strategy == "keep_current"
		if !matches || r.State != "delegated" || r.Grantee != w.Agent || r.Region != w.Region {
			return store.ErrCreativeAccessDenied
		}
	} else if r.State == "delegated" && w.Action != "revoke" {
		return store.ErrCreativeAccessDenied
	}
	switch w.Action {
	case "propose":
		if r.State != "open" {
			return ErrResolutionStale
		}
	case "revoke":
		// The locked phase also accepts a refusal of a pending request.
		return nil
	case "delegate":
		if r.Pixel == nil || r.CopyOnly {
			return store.ErrCreativeAccessDenied
		}
	default:
		if !slices.Contains(r.strategies(), w.Action) {
			return store.ErrCreativeAccessDenied
		}
	}
	return nil
}

func (w *reviewedWrite) region(ctx context.Context, tx runReader, r reviewRecord, c Canvas) (string, error) {
	if w.Region == "" {
		return "", nil
	}
	var root string
	err := tx.QueryRow(ctx, "creative_image_edit_inputs", "manifest_id", `
 id=$2 AND document_id=$3 AND session_id=$4 AND revision=$5 AND layer_id=$6 AND face=$7
 AND usage='limited' AND kind='selection' AND width=$8 AND height=$9 AND expires_at>clock_timestamp()
 AND EXISTS (SELECT 1 FROM creative_nodes n JOIN creative_canvases v ON (v.account_id,v.id)=(n.account_id,n.canvas_id)
 JOIN creative_projects p ON (p.account_id,p.id)=(v.account_id,v.project_id)
 WHERE n.account_id=$1 AND n.id=creative_image_edit_inputs.node_id AND n.document_id=$3
 AND n.canvas_id=creative_image_edit_inputs.canvas_id AND p.id=creative_image_edit_inputs.project_id AND p.archived_at IS NULL)`,
		w.Region, r.Doc, r.ID, r.At, r.Base.ID, r.Face, c.Width, c.Height).Scan(&root)
	if errors.Is(err, store.ErrNoRows) {
		return "", store.ErrCreativeAccessDenied
	}
	return root, err
}

func (s TileUploads) DecideResolution(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return s.decideReview(ctx, scope, c, "")
}

// The authenticated run is supplied by the tool adapter, never decoded
// from the decision envelope. Only the photographer can issue a grant.
func (s TileUploads) decideReview(ctx context.Context, scope store.AccountScope, c creativeops.Command, agent string) (creativeops.Receipt, error) {
	w := reviewedWrite{Agent: agent}
	if err := creativeops.Decode(c.Payload, &w.reviewInput); err != nil {
		return creativeops.Receipt{}, err
	}
	if isEditPlan(w.ID) && agent == "" {
		return prepareCommand(ctx, scope, c, "image_document.resolve", "manual_write", func(tx store.TxAccountScope, in reviewInput) (creativeops.Outcome, error) {
			return decideEditPlan(ctx, tx, in)
		})
	}
	if err := w.validate(); err != nil {
		return creativeops.Receipt{}, err
	}
	key := "image_document.resolve"
	if agent != "" {
		key += "." + digest(agent)
	}
	if w.withCandidate() {
		exec := creativeops.Executor{}
		if receipt, err := exec.LookupCommandLocked(ctx, scope, key, c); !errors.Is(err, creativeops.ErrNotFound) {
			return receipt, err
		}
		if err := w.verify(ctx, scope, s); err != nil {
			// A concurrent identical submission can finish during the object reads.
			if receipt, replayed := exec.LookupCommandLocked(ctx, scope, key, c); replayed == nil {
				return receipt, nil
			}
			return creativeops.Receipt{}, err
		}
	}
	return prepareCommand(ctx, scope, c, key, "manual_write", func(tx store.TxAccountScope, _ reviewInput) (creativeops.Outcome, error) {
		return w.apply(ctx, tx, c.OperationID)
	})
}

func (w *reviewedWrite) verify(ctx context.Context, scope store.AccountScope, s TileUploads) error {
	var r reviewRecord
	var canvas Canvas
	var coverage [][]byte
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, w.Doc, TypeKey, 0)
		if err != nil {
			return err
		}
		r, err = loadReview(ctx, tx, w.Doc, w.ID)
		if err != nil {
			return err
		}
		if err = w.allowed(r); err != nil {
			return err
		}
		if err = r.check(ctx, tx, cur); err != nil {
			return err
		}
		d, err := reviewImage(ctx, cur)
		if err != nil {
			return err
		}
		canvas = d.Canvas
		w.Operation = r.Operation
		w.RegionRoot, err = w.region(ctx, tx, r, canvas)
		if err != nil {
			return err
		}
		coverage, err = r.evidence(ctx, tx, canvas)
		return err
	})
	if err != nil {
		return err
	}
	if s.Media == nil {
		return ErrResolutionStale
	}
	// Delegation never grants even uncontested pixels outside the mask.
	if w.Agent != "" || w.Action == "delegate" {
		coverage = [][]byte{{255}}
	}
	return s.VerifyReviewedPixels(ctx, scope, *r.Pixel, w.Root, w.RegionRoot, r.protect(canvas, coverage))
}

func (w *reviewedWrite) apply(ctx context.Context, tx store.TxAccountScope, op string) (creativeops.Outcome, error) {
	preliminary, err := loadReview(ctx, tx, w.Doc, w.ID)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	var cur creativedocument.Current
	run := preliminary.Run
	if w.Agent != "" {
		run = w.Agent
	} else if w.Action == "delegate" {
		run = w.Run
	}
	if run != "" {
		cur, err = lockRun(ctx, tx, w.Doc, run)
	} else {
		cur, err = creativedocument.LockCurrentInTx(ctx, tx, w.Doc, TypeKey)
	}
	if err != nil {
		return creativeops.Outcome{}, err
	}
	r, err := loadReview(ctx, tx, w.Doc, w.ID)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if err = w.allowed(r); err != nil {
		return creativeops.Outcome{}, err
	}
	if w.Action != "revoke" {
		if err = w.recheck(ctx, tx, cur, r); err != nil {
			return creativeops.Outcome{}, err
		}
	}
	seq, err := tx.ImageEventHead(ctx, r.Doc)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if err = w.bindResolutionGrant(ctx, tx, &r, seq, cur.Revision); err != nil {
		return creativeops.Outcome{}, err
	}
	result, err := w.publish(ctx, tx, cur, r)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	return result.finish(ctx, tx, r, *w, op, seq+1, cur.Revision)
}

func (w *reviewedWrite) recheck(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, r reviewRecord) error {
	if err := r.check(ctx, tx, cur); err != nil {
		return err
	}
	if w.Action != "manual" && w.Action != "delegate" && w.Agent == "" {
		return nil
	}
	if w.Agent != "" || w.Action == "delegate" {
		sealed, err := isSealed(ctx, tx, r.Doc, cmp.Or(w.Agent, w.Run))
		if err != nil {
			return err
		}
		if sealed {
			return ErrResolutionStale
		}
	}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return err
	}
	root, err := w.region(ctx, tx, r, d.Canvas)
	if err != nil {
		return err
	}
	if w.withCandidate() && (root != w.RegionRoot || r.Operation != w.Operation) {
		return ErrResolutionStale
	}
	return nil
}

type reviewResult struct {
	State, Layer string
	Revision     int64
}

func (w *reviewedWrite) publish(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, r reviewRecord) (reviewResult, error) {
	result := reviewResult{Revision: cur.Revision, Layer: r.Base.ID, State: map[string]string{"delegate": "delegated", "propose": "proposed", "revoke": "revoked", "keep_current": "kept", "save_copy": "copied", "apply_proposal": "applied", "manual": "applied"}[w.Action]}
	if result.State != "copied" && result.State != "applied" {
		return result, nil
	}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return result, err
	}
	start := slices.Clone(d.Layers)
	before := d.units()
	if w.Action == "save_copy" {
		result.Layer = d.addReviewCopy(r.Proposal)
	} else {
		if err = w.replace(ctx, tx, &d, r); err != nil {
			return result, err
		}
	}
	diff := decisionImage{doc: r.Doc, at: cur.Revision, image: d}
	diff.touched, diff.changes = unitDiff(before, d.units())
	if len(diff.touched) == 0 {
		result.State = "kept"
		return result, nil
	}
	if w.Action != "save_copy" && !slices.Equal(diff.touched, []string{r.Unit}) {
		return result, ErrResolutionStale
	}
	if err = validateReview(ctx, start, d); err != nil {
		return result, err
	}
	result.Revision, err = w.command(ctx, tx, cur, diff)
	return result, err
}

func (d *DocumentState) addReviewCopy(copy Layer) string {
	copy.ID = "lyr_" + digest(uuid.NewString())[:21]
	name := []rune(copy.Name)
	copy.Name = string(name[:min(len(name), 190)]) + " · 副本"
	copy.Parent, copy.Order, copy.Clipped, copy.Visible = nil, 0, false, false
	for _, l := range d.Layers {
		if l.Parent == nil {
			copy.Order = max(copy.Order, l.Order+1)
		}
	}
	d.Layers = append(d.Layers, copy)
	return copy.ID
}

func (w *reviewedWrite) replace(ctx context.Context, tx store.TxAccountScope, d *DocumentState, r reviewRecord) error {
	target, err := d.find(r.Base.ID)
	if err != nil {
		return ErrResolutionStale
	}
	if w.Action == "apply_proposal" {
		*target = r.Proposal
		return nil
	}
	// A fully retained face is a decision only. Even clearing the
	// clean flag here would publish a spurious pixel revision.
	if r.Face == "image" && target.Root == w.Root || r.Face == "mask" && target.Mask != nil && target.Mask.Root == w.Root {
		return nil
	}
	bounds := Bounds{}
	if w.Root != "" {
		m, err := readManifest(ctx, tx, w.Root)
		if err != nil {
			return err
		}
		if err = checkSlots(ctx, tx, m); err != nil {
			return err
		}
		bounds = m.Bounds
	}
	if r.Face == "image" {
		target.Paint = target.Paint.dirty()
		target.Root, target.Bounds = w.Root, bounds
	} else {
		mask := *target.Mask
		mask.Paint = mask.Paint.dirty()
		mask.Root = w.Root
		target.Mask = &mask
	}
	return nil
}

func validateReview(ctx context.Context, start []Layer, d DocumentState) error {
	if err := checkLocked(start, d, false); err != nil {
		return err
	}
	prev, err := adjustmentBases(start)
	if err != nil {
		return err
	}
	if err = d.validateTransition(prev); err != nil {
		return err
	}
	return d.checkReader(ctx)
}

func (w *reviewedWrite) command(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, diff decisionImage) (int64, error) {
	expected := map[string]*string{}
	for _, unit := range diff.touched {
		expected[unit] = nil
		if rev, ok := cur.UnitRevs[unit]; ok {
			v := decimal(rev)
			expected[unit] = &v
		}
	}
	raw, err := json.Marshal(map[string]any{"document_id": w.Doc, "expected": expected, "operations": []map[string]string{{"op": "apply_run_decision"}}})
	if err != nil {
		return 0, err
	}
	actor := creativedocument.Photographer
	if w.Agent != "" {
		actor = creativedocument.Actor{Kind: "agent", RunID: &w.Agent}
	}
	result, err := creativedocument.CommandInTx(context.WithValue(ctx, decisionKey{}, diff), tx, actor, raw)
	return int64(result.Revision), err
}

func (result reviewResult) finish(ctx context.Context, tx store.TxAccountScope, r reviewRecord, w reviewedWrite, op string, seq, previous int64) (creativeops.Outcome, error) {
	if result.State != "delegated" {
		r.Grant = nil
	}
	n, err := tx.Update(ctx, "creative_image_resolutions", "plan=$9,state=$2,operation_id=$3,grantee=NULLIF($4,''),region_id=NULLIF($5,''),strategy=NULLIF($6,'')", "id=$7 AND operation_id=$8 AND expires_at>clock_timestamp()", result.State, op, w.Run, w.Region, w.Strategy, r.ID, r.Operation, r.reviewPlan)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if n != 1 {
		return creativeops.Outcome{}, ErrResolutionStale
	}
	response := map[string]any{"resolution_id": r.ID, "state": result.State, "at_revision": decimal(r.At), "layer_id": result.Layer}
	if result.Revision == previous {
		err = r.notice(ctx, tx, op, w.Action, previous, seq)
	} else {
		var action string
		action, err = result.link(ctx, tx, r, op, seq)
		response["written_revision"], response["previous_revision"], response["action_ids"] = decimal(result.Revision), decimal(previous), []string{action}
	}
	if err != nil {
		return creativeops.Outcome{}, err
	}
	if r.Run != "" && (result.State == "kept" && r.Direction == "undo" || result.State == "applied") {
		if err = result.decide(ctx, tx, r, seq); err != nil {
			return creativeops.Outcome{}, err
		}
	}
	return cmdOutcome(response)
}

func (result reviewResult) link(ctx context.Context, tx store.TxAccountScope, r reviewRecord, op string, seq int64) (string, error) {
	n, err := tx.Update(ctx, "creative_image_collaboration_events", "operation_id=$2,resolution_id=$3,target_action_ids=$4", "document_id=$5 AND revision=$6 AND seq=$7 AND operation_id IS NULL", op, r.ID, []string{r.Key}, r.Doc, result.Revision, seq)
	if err != nil {
		return "", err
	}
	if n != 1 {
		return "", ErrResolutionStale
	}
	var action string
	err = tx.QueryRow(ctx, "creative_image_collaboration_events", "action_id", "document_id=$2 AND seq=$3", r.Doc, seq).Scan(&action)
	return action, err
}

func (result reviewResult) decide(ctx context.Context, tx store.TxAccountScope, r reviewRecord, seq int64) error {
	kind := "keep"
	if result.State == "applied" {
		if r.Direction == "undo" {
			kind = "revert"
		} else {
			kind = "reapply"
		}
	}
	if kind == "revert" {
		_, err := tx.Update(ctx, "creative_image_run_steps", "state='revoked'", "document_id=$2 AND run_id=$3 AND state='pending' AND dependencies && $4::text[]", r.Doc, r.Run, []string{"*", r.Unit})
		if err != nil {
			return err
		}
	}
	_, err := tx.Update(ctx, "creative_image_collaboration_events", "kind=$2,decision_run_id=$3,decision_scope='entries'", "document_id=$4 AND seq=$5", kind, r.Run, r.Doc, seq)
	return err
}
