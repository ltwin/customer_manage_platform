---
name: shoot-recheck
description: 创作者指明要补审的原始白模。只读，保留原动作。
metadata:
  prompt-scope: confirmed-direction
allowed-tools: delegate_task
---

# 补审已有白模

创作者在历史候选上请求补审时，单独调用 delegate_task 一次。agent 为 visual-reviewer，references 数组中只填创作者指定的一个 ccst_ 开头的试摆编号，task 为“独立读图并对照确认方向”。系统按原机位重建，核对原图与版本。不要重新试摆，不要读其他材料。成功后说一句最值得注意的取舍，具体意见在原图下查看。没有报告就简短说明不确定性并停下。
