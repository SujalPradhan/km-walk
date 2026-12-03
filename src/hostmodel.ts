export interface Member { id: string; name: string; team: string | null; dist: number }
export interface TeamRow { key: string; name: string; members: number; dist: number }

export const initials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean).map((w) => Array.from(w));
  const text = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? ['?']).slice(0, 2).join('');
  return text.toUpperCase();
};

export const teamKey = (team: string | null | undefined) => (team ?? '').trim().toLowerCase();

/** Teams ranked by distance. Case and spacing are ignored; the first spelling seen is shown. People without a team are not a team. */
export function groupTeams(people: readonly Member[]): TeamRow[] {
  const map = new Map<string, TeamRow>();
  for (const p of people) {
    const key = teamKey(p.team);
    if (!key) continue;
    const row = map.get(key) ?? { key, name: (p.team ?? '').trim(), members: 0, dist: 0 };
    row.members++;
    row.dist += Number.isFinite(p.dist) ? Math.max(0, p.dist) : 0;
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => b.dist - a.dist || a.name.localeCompare(b.name));
}

/** Highest celebration mark passed: 100 m, 500 m, then every full kilometre. */
export const markOf = (metres: number) => (metres >= 1000 ? Math.floor(metres / 1000) * 1000 : metres >= 500 ? 500 : metres >= 100 ? 100 : 0);
export const markText = (mark: number) => (mark >= 1000 ? `${mark / 1000} km` : `${mark} m`);

export const distText = (metres: number) => (metres >= 1000 ? `${(metres / 1000).toFixed(2)} km` : `${Math.round(metres)} m`);

export type Tone = 'good' | 'warn' | 'mute';

/** Dot colour and a short hint for one person; no hint while they are counting fine. */
export function statusOf(p: { on: boolean; fresh: boolean; status: string; speed: number; steps?: number }): { tone: Tone; hint: string } {
  if (!p.on) return { tone: 'mute', hint: 'Offline' };
  if (!p.fresh) return { tone: 'mute', hint: p.steps ? 'No signal' : 'Getting ready' };
  const warn: Record<string, string> = { back: 'Step back', closer: 'Move closer', nobody: 'Not in view', frame: 'Stay in view' };
  if (warn[p.status]) return { tone: 'warn', hint: warn[p.status] };
  if (p.speed < 0.15) return { tone: 'mute', hint: 'Not moving' };
  return { tone: 'good', hint: '' };
}
