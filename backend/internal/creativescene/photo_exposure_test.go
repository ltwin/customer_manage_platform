package creativescene_test

import (
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
)

func TestPhotoCameraStudioExposure(t *testing.T) {
	s := validScene()
	o := s.Objects[3]
	o.Camera.ExposureMode = ptr(creativescene.ExposurePhoto)
	o.Camera.FStop = f64(8)
	o.Camera.ShutterS = f64(1.0 / 125)
	if err := creativescene.Validate(s); err != nil {
		t.Fatal(err)
	}
	exposure := creativescene.RenderExposure(s, creativescene.RenderRequest{Mode: "lit", CameraObjectID: o.ID})
	if exposure == nil || exposure.Mode != "photo" || exposure.EV100 == nil || *exposure.EV100 != 12.97 {
		t.Fatalf("missing manual exposure: %+v", exposure)
	}
	fp := func(pass string) string {
		v, ok := creativescene.Fingerprint(s, o.ID, pass)
		if !ok {
			t.Fatal("missing camera")
		}
		return v
	}
	before, clay := fp("lit"), fp("clay")
	s.Render.ExposureEV = 3
	if before != fp("lit") {
		t.Error("legacy look has no effect")
	}
	o.Camera.FStop = f64(4)
	if before == fp("lit") || clay != fp("clay") {
		t.Error("aperture must change only lit shots without depth of field")
	}
	// Same EV, different flash contribution.
	o.Camera.ShutterS = f64(1.0 / 500)
	if before == fp("lit") {
		t.Error("key must preserve real shutter time")
	}
	s.Render.ExposureMode = creativescene.ExposurePhoto
	if creativescene.Validate(s) == nil {
		t.Error("a default viewport has no shutter")
	}
}
