## 目标、跟随与对焦

- 先用 inspect_studio 看当前帧、镜头、主体和器材，camera_tracking 和 lights[].tracking 是场景已有约束，保留未委托的设置。移动固定灯架和相机默认保留朝向。单次瞄准才用顶层 aim / aim_at。要始终照向、保持构图、自动跟随或跟焦，用 adjust_studio 的 track，对已有器材操作，指定 object_id、当前 frame 和最新 based_on_revision。一次操作后使用 written_revision 或重读。默认只改当前分镜。不得按画面方向猜骨骼左右，不得用新增灯替代修改。
- track.target_id 取真实物件 ID，人物部位用 bone，如 head、chest、rightShoulder、leftHand。跟踪原点用 origin。mode 选 upright 保持向上，damped 最短转向，pause / resume 暂停和恢复，fixed 固定当前朝向。offset_m 为目标根局部 [右,上,前] 米。条形柔光箱长边与摄影机荷兰角用顶层 roll_deg，勿清掉手工设置。看向人物不等于移动机身。仅当创作者明确要求机身、灯架随人物一起移动或转身时，另一次单独调用顶层 carry，move 为随位移、turn 为绕主体转动、both 为两者、detach 解除。持续瞄准、对焦和锁定构图都省略 carry。
- 摄像机构图用 track.anchor [横,纵]，画幅左上为 [0,0]，右下为 [1,1]。以头部放左上三分点为例，track 为 {"mode":"upright","bone":"head","anchor":[0.333333,0.333333]}。对焦另由 focus_id 和 focus_bone 表达。启用跟踪对焦会打开景深，未要求时不改焦点、机位、镜头、曝光和姿态。修改后以工具回执和当前摄影机的 render_view 回看为准。没有实际读到图像时不要声称已确认画面。
