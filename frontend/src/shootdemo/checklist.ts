// Users check the box in the board. A bullet written by an assistant
// should neither duplicate the control nor mark anything as completed.
export function preparationLines(value: string) {
  return Array.from(
    new Set(
      value
        .split(/\r?\n/)
        .map((line) =>
          line
            .trim()
            .replace(/^(?:[-+*•]\s+|\d+[.)、]\s*)?(?:☐|□|\[ \])\s*/u, '')
            .replace(/^(?:[-+*•]\s+|\d+[.)、]\s+)/u, '')
            .trim(),
        )
        .filter(Boolean),
    ),
  )
}
export const spoken = (cue: string) => cue.trim().replace(/^(?:动作)?口令\s*[：:]\s*/, '') || '动作口令未填写'
