package creativescene

func assemblyFrame(scene Scene, frame int) Scene {
	snapshot := EvaluateAt(scene, frame)
	for i, o := range snapshot.Objects {
		obj := &snapshot.Objects[i]
		obj.BoneLinks = nil
		for _, link := range o.BoneLinks {
			if link.Frame > frame {
				break
			}
			obj.BoneLinks = nil
			obj.Transform = o.Transform
			if link.Placement != nil {
				obj.Transform = *link.Placement
			}
			if link.Mode != "free" {
				link.Frame = 0
				link.Placement = nil
				obj.BoneLinks = []BoneLink{link}
			}
		}
	}
	return snapshot
}

// A grip with only one endpoint is not reusable. Never retain a reference
// to a person in another document or silently detach a selected prop.
func checkAssemblyBindings(objects []Object) error {
	ids := indexObjects(objects)
	for _, o := range objects {
		for _, link := range o.BoneLinks {
			if _, ok := ids[link.ActorID]; !ok {
				return invalid("组合内的「%s」有骨骼绑定，请同时选择对应人物", o.Name)
			}
		}
	}
	return nil
}

func assemblyBinding(o Object, ids map[string]string) *AssemblyBinding {
	if len(o.BoneLinks) == 0 {
		return nil
	}
	link := o.BoneLinks[0]
	return &AssemblyBinding{Mode: link.Mode, ActorLocalID: ids[link.ActorID], Driver: link.Driver, Targets: link.Targets}
}

func unpackAssemblyBinding(binding *AssemblyBinding, ids map[string]string) []BoneLink {
	if binding == nil {
		return nil
	}
	return []BoneLink{{Frame: 0, Mode: binding.Mode, ActorID: ids[binding.ActorLocalID], Driver: binding.Driver, Targets: binding.Targets}}
}
