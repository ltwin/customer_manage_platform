#target photoshop
// Run per case. Complex cases use Actions recorded on the target Photoshop build.
(function () {
    var input = Folder.selectDialog("选择包含 base.png 与 source.png 的目录");
    if (!input) return;
    var out = Folder.selectDialog("选择输出目录");
    if (!out) return;
    var id = prompt("输入 cases.json 中的用例 ID", "Curves");
    if (!id || !/^[A-Za-z0-9-]+$/.test(id)) return;
    var dest = new File(out.fsName + "/" + id + ".png");
    if (dest.exists) throw new Error("该用例已有输出，请选空目录");
    var doc = app.open(new File(input.fsName + "/base.png"));
    try {
        if (doc.bitsPerChannel != BitsPerChannelType.EIGHT || doc.mode != DocumentMode.RGB)
            throw new Error("输入须为 8 位 RGB");
        var match = /^([A-Z]+)-(50|100)$/.exec(id);
        if (match) {
            var mode = BlendMode[match[1]];
            if (mode === undefined) throw new Error("当前版本无此枚举，请按指南手工采集");
            var src = app.open(new File(input.fsName + "/source.png"));
            try { src.activeLayer.duplicate(doc, ElementPlacement.PLACEATBEGINNING); }
            finally { src.close(SaveOptions.DONOTSAVECHANGES); }
            app.activeDocument = doc;
            doc.activeLayer.blendMode = mode;
            doc.activeLayer.opacity = Number(match[2]);
        } else {
            app.doAction(id, "I0-reference");
        }
        doc.saveAs(dest, new PNGSaveOptions(), true, Extension.LOWERCASE);
    } finally {
        doc.close(SaveOptions.DONOTSAVECHANGES);
    }
}());
