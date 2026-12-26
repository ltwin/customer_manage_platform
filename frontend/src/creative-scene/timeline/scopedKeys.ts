import type { AnimationPatch, Key, Marker } from "../api.ts";
import type { Sample } from "./channels.ts";
import { sampleKeys } from "./evaluate.ts";

type Track = { path: string; keys: readonly Key[]; sample: Sample; base: unknown };

/** Keep the values at neighbouring cuts when a scoped edit splits a channel.
 * Sample from the untouched channel, including its backward extrapolation.
 * Relationship edits may stop at an earlier handover inside a shot. */
export function scopedKeys(
  { path, keys, sample, base }: Track,
  frame: number,
  value: unknown,
  markers: readonly Marker[],
  scope: "shot" | "interval",
  relationEnd?: number,
): NonNullable<AnimationPatch["set"]> {
  const set: NonNullable<AnimationPatch["set"]> = [];
  const prior = keys.findLast((k) => k.frame < frame);
  const after = keys.find((k) => k.frame > frame);
  const cuts = new Set(markers.map((m) => m.frame));
  const written = new Set(keys.map((k) => k.frame));
  const fence = (at: number) => {
    if (at === frame || written.has(at)) return;
    const interp = keys.findLast((k) => k.frame < at)?.interp ?? "constant";
    set.push({ path, frame: at, value: sampleKeys(sample, keys, at) ?? base, interp });
    written.add(at);
  };
  if (frame > 0 && !prior) fence(0);
  if (prior && prior.interp !== "constant") {
    for (const cut of cuts) if (prior.frame < cut && cut < frame) fence(cut);
    if (scope === "interval") fence(frame - 1);
  }
  let end = relationEnd;
  if (scope === "shot") {
    for (const cut of cuts) if (cut > frame && (end === undefined || cut < end)) end = cut;
  }
  if (end !== undefined && (!after || end < after.frame)) {
    fence(end);
    // Adding a sampled key to an eased curve can change its later samples.
    if (after) for (const cut of cuts) if (cut > end && cut < after.frame) fence(cut);
  }
  set.push({ path, frame, value, interp: "constant" });
  return set;
}
