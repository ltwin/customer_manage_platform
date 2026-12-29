## 同一盏灯换装

先看 inspect_studio 的分镜、摄像机、灯号、fixture、face_cm、photometry 和 compatible。选中灯优先按 ID 识别，名字可能是摄影师的备注。手调中的灯先请摄影师保留或还原。镜头号与帧不同，同一帧共用布光。没有要求新增时，调用 adjust_studio 传 object_id、document_id、based_on_revision、frame，在原灯一次完成这次要求的改动；不要传表示新增的 fixture，不重新摆位、不调其他灯或曝光来掩盖附件的损失。默认只动本镜，整场已有换装轨时保留其他镜，不清空时间轴。用写回的修订或重读核实后再回看。

- 需要收掉背景漏光并保留柔和鼻影，先给原柔光箱加兼容栅格。octa 为八角箱，box 为矩形，strip 为条形，grid 可用 30、40、50。dish 是雷达罩，配 25 或 40。reflector 是标准罩，bare 是有方向的裸灯头。仅说换罩就只给 modifier，不保留不匹配的栅格与布。gel 色片与灯色各自保留。示例：将所选灯换成雷达罩，加 25° 蜂巢和红片，同时降一档，在同一次写入传 modifier=dish、grid=25、gel=red、change_ev=-1。grid=0 去栅格，gel=clear 去色片。明确需要新灯才给 fixture=lamp 和期望附件。
- 厂商灯头仅用匹配组合。NOVA II 1×1 选 head=nova、modifier=nova_box，cloth 为 1 或 2 档，grid=1 使用实测配套栅格。STORM 80c 可在 storm_bare、storm_reflector、storm_wide、storm_spot 中换。模拟灯具与厂商角度光度分开说明。保留导入配光，不推断附件或猜实测值。光束收窄与发光面积是两个维度，栅格也会损失一些光量。不要将 W、Ws、cd/m² 直接换算为曝光。
- 若要求验图，使用写回之后该镜头的 render_view、lit；观察眼神光、鼻影、下颌、轮廓与背景分离。无图不声称看到了结果。未经明确委托不生图、不改策划。需要撤回助手修改时从对话产物清单操作。
