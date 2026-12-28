package socialsearch

import "testing"

func TestImageIdentities(t *testing.T) {
	p, err := parseDataX([]byte(`{"items":[
 {"note_id":"note123","image_id":"A","image_url":"https://sns-img-qc.xhscdn.com/a?imageView2/2/format/png","width":9999},
 {"note_id":"note123","image_id":"B","image_url":"https://sns-img-qc.xhscdn.com/b?sign=x"},
 {"note_id":"note234","image_id":"A","image_url":"https://sns-img-qc.xhscdn.com/c"},
 {"note_id":"note123","image_id":"C","image_url":"https://sns-img-qc.xhscdn.com/b?sign=x"}
 ]}`))
	if err != nil {
		t.Fatal(err)
	}
	items := Unique(p.Items)
	if len(items) != 2 || items[0].Post != items[1].Post || items[0].Preview == items[0].Original || items[0].Preview == "" || items[1].Preview != "" {
		t.Fatal(items)
	}
}
