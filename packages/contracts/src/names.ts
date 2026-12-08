import { createHash } from "node:crypto";

/**
 * Run codenames: an adjective and a sea creature, like "calm-manta". The run id stays the identifier everywhere
 * (events, branches, worktrees); the name is what people read and type. A name already taken gets a number.
 * Idea from Navarch's run codenames (ADR 0027), with Manta's own theme.
 */
export const ADJECTIVES = [
  "able", "agile", "amber", "ancient", "arctic", "azure", "bold", "brave",
  "bright", "brisk", "calm", "clever", "coral", "crimson", "daring", "deep",
  "eager", "early", "fair", "fast", "fearless", "fierce", "firm", "fleet",
  "gentle", "golden", "grand", "hardy", "honest", "humble", "iron", "jade",
  "jolly", "keen", "kind", "lively", "loyal", "lucky", "mighty", "misty",
  "noble", "patient", "polar", "proud", "quick", "quiet", "rapid", "royal",
  "salty", "silent", "silver", "sly", "solid", "stark", "steady", "stormy",
  "sturdy", "swift", "tidal", "true", "valiant", "vivid", "wild", "witty",
] as const;

export const CREATURES = [
  "manta", "orca", "dolphin", "turtle", "seal", "otter", "narwhal", "beluga",
  "marlin", "tuna", "sailfish", "swordfish", "barracuda", "grouper", "snapper", "mackerel",
  "seahorse", "starfish", "urchin", "anemone", "nautilus", "octopus", "squid", "cuttlefish",
  "lobster", "crab", "shrimp", "krill", "jellyfish", "coral", "kelp", "clam",
  "pelican", "puffin", "albatross", "petrel", "tern", "gull", "heron", "osprey",
  "eel", "ray", "skate", "shark", "wrasse", "goby", "angelfish", "pufferfish",
  "dugong", "manatee", "walrus", "porpoise", "stingray", "lionfish", "oarfish", "sunfish",
  "limpet", "cowrie", "conch", "whelk", "sponge", "plankton", "triton", "sargassum",
] as const;

/** The codename a seed (a run id) maps to, always the same for the same seed. */
export function codename(seed: string): string {
  const h = createHash("sha256").update(seed).digest();
  return `${ADJECTIVES[h[0]! % ADJECTIVES.length]}-${CREATURES[h[1]! % CREATURES.length]}`;
}

/** The seed's codename, with the lowest number that makes it unique among `taken`. */
export function uniqueCodename(seed: string, taken: (name: string) => boolean): string {
  const base = codename(seed);
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

/** Whether a reference looks like a run name rather than a run id. */
export function isRunName(ref: string): boolean {
  return /^[a-z]+-[a-z]+(-\d+)?$/.test(ref);
}
