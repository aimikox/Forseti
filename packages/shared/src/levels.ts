export function xpToNextLevel(level: number): number {
  return 5 * level * level + 50 * level + 100;
}

export function levelFromXp(totalXp: number): { level: number; levelXp: number; levelXpNeeded: number } {
  let level = 0;
  let remaining = Math.max(0, Math.floor(totalXp));
  while (remaining >= xpToNextLevel(level)) {
    remaining -= xpToNextLevel(level);
    level++;
  }
  return { level, levelXp: remaining, levelXpNeeded: xpToNextLevel(level) };
}

// Gesamt-XP, die für das Erreichen von `level` nötig ist.
export function totalXpForLevel(level: number): number {
  let total = 0;
  for (let l = 0; l < level; l++) total += xpToNextLevel(l);
  return total;
}
