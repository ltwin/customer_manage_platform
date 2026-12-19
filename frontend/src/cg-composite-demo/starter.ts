export function projectStarter(
  area: { x: number; y: number; width: number; height: number },
  width: number,
  height: number,
) {
  // The blank scene's 50 mm camera looks down -Z at a plane 4.4 m away.
  const units = (4.4 * 36) / 50 / Math.max(width, height)
  return {
    position: [(area.x + area.width / 2 - width / 2) * units, 0.9 + (height / 2 - area.y - area.height) * units, 0],
    params: {
      width: Math.max(0.01, area.width * units),
      height: Math.max(0.01, area.height * units),
      depth: Math.max(0.01, Math.min(area.width, area.height) * units * 0.35),
    },
  }
}
