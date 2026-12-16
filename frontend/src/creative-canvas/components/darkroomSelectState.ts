let openCount = 0

export function hasOpenDarkroomSelect(): boolean {
  return openCount > 0
}

export function incrementDarkroomSelectOpen(): void {
  openCount += 1
}

export function decrementDarkroomSelectOpen(): void {
  openCount = Math.max(0, openCount - 1)
}
