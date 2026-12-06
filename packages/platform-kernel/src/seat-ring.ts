import type {
  SeatStatus,
  TeamConfig,
  TurnDirection,
  TurnScheduleMode,
} from "./types.js";

/**
 * Circular table helpers unifying 1v1, 2v2 simultaneous team, N-pattern cross-team,
 * directional 3-4P FFA (clockwise/counterclockwise + elimination), and seat adjacency.
 */

export function activeSeatsList(seats: readonly SeatStatus[]): SeatStatus[] {
  return seats.filter((s) => !s.eliminated);
}

export function teamOfSeat(
  teams: readonly TeamConfig[] | undefined,
  seatIndex: number,
): TeamConfig | undefined {
  if (!teams) return undefined;
  return teams.find((t) => t.seats.indexOf(seatIndex) >= 0);
}

export function teammatesOfSeat(
  teams: readonly TeamConfig[] | undefined,
  seatIndex: number,
): number[] {
  const team = teamOfSeat(teams, seatIndex);
  if (!team) return [seatIndex];
  return team.seats.slice();
}

export function isSameTeam(
  teams: readonly TeamConfig[] | undefined,
  seatA: number,
  seatB: number,
): boolean {
  if (seatA === seatB) return true;
  const teamA = teamOfSeat(teams, seatA);
  return teamA !== undefined && teamA.seats.indexOf(seatB) >= 0;
}

export function nextActiveSeat(
  seats: readonly SeatStatus[],
  currentSeat: number,
  direction: TurnDirection = "clockwise",
): number | null {
  const n = seats.length;
  if (n === 0) return null;
  const step = direction === "clockwise" ? 1 : -1;
  for (let offset = 1; offset <= n; offset++) {
    const candidateIdx = (currentSeat + offset * step + n * 2) % n;
    const seat = seats[candidateIdx];
    if (seat && !seat.eliminated) return seat.seatIndex;
  }
  return null;
}

/**
 * Immediate active left and right neighbors around the circular table
 * (supports left/right neighbor targeting rules in multiplayer free-for-all formats).
 */
export function adjacentActiveSeats(
  seats: readonly SeatStatus[],
  seatIndex: number,
): number[] {
  const active = seats.filter((s) => !s.eliminated);
  if (active.length <= 1) return [];
  const pos = active.findIndex((s) => s.seatIndex === seatIndex);
  if (pos < 0) return [];
  if (active.length === 2) {
    return [active[(pos + 1) % 2]!.seatIndex];
  }
  const right = active[(pos + 1) % active.length]!.seatIndex;
  const left = active[(pos - 1 + active.length) % active.length]!.seatIndex;
  return left === right ? [right] : [left, right];
}

/**
 * Returns active seats in priority/action order starting from `startSeat`
 * (or the seat immediately following `startSeat` when `includeStart` is false).
 */
export function orderedPriorityRing(
  seats: readonly SeatStatus[],
  startSeat: number,
  direction: TurnDirection = "clockwise",
  includeStart = true,
): number[] {
  const n = seats.length;
  if (n === 0) return [];
  const step = direction === "clockwise" ? 1 : -1;
  const out: number[] = [];
  const firstOffset = includeStart ? 0 : 1;
  for (let i = firstOffset; i < n + firstOffset; i++) {
    if (out.length >= n) break;
    const idx = (startSeat + i * step + n * 2) % n;
    const seat = seats[idx];
    if (seat && !seat.eliminated && out.indexOf(seat.seatIndex) < 0) {
      out.push(seat.seatIndex);
    }
  }
  return out;
}

/**
 * Builds the N-pattern cross-team turn order (e.g. A1 -> B1 -> A2 -> B2).
 */
export function buildNPatternOrder(teams: readonly TeamConfig[]): number[] {
  if (teams.length === 0) return [];
  const maxLen = Math.max(...teams.map((t) => t.seats.length));
  const order: number[] = [];
  for (let slot = 0; slot < maxLen; slot++) {
    for (let ti = 0; ti < teams.length; ti++) {
      const seat = teams[ti]!.seats[slot];
      if (seat !== undefined) order.push(seat);
    }
  }
  return order;
}

export function nextTurnSeats(params: {
  seats: readonly SeatStatus[];
  teams?: readonly TeamConfig[];
  schedule: TurnScheduleMode;
  currentActiveSeats: readonly number[];
  direction: TurnDirection;
}): { activeSeats: number[]; activeTeamId?: string } {
  const { seats, teams, schedule, currentActiveSeats, direction } = params;

  if (schedule === "simultaneous_team" && teams && teams.length > 0) {
    const currentTeamIdx = teams.findIndex((t) =>
      currentActiveSeats.some((s) => t.seats.indexOf(s) >= 0),
    );
    const step = direction === "clockwise" ? 1 : -1;
    for (let offset = 1; offset <= teams.length; offset++) {
      const nextIdx =
        (Math.max(0, currentTeamIdx) + offset * step + teams.length * 2) %
        teams.length;
      const team = teams[nextIdx]!;
      const alive = team.seats.filter((s) => {
        const st = seats[s];
        return st !== undefined && !st.eliminated;
      });
      if (alive.length > 0) {
        return { activeSeats: alive, activeTeamId: team.teamId };
      }
    }
    return { activeSeats: [] };
  }

  if (schedule === "n_pattern_team" && teams && teams.length > 0) {
    const order = buildNPatternOrder(teams);
    const curr = currentActiveSeats[0] ?? order[0] ?? 0;
    const pos = order.indexOf(curr);
    for (let offset = 1; offset <= order.length; offset++) {
      const candidate = order[(Math.max(0, pos) + offset) % order.length]!;
      const st = seats[candidate];
      if (st && !st.eliminated) {
        const team = teamOfSeat(teams, candidate);
        return team
          ? { activeSeats: [candidate], activeTeamId: team.teamId }
          : { activeSeats: [candidate] };
      }
    }
    return { activeSeats: [] };
  }

  // alternating_seat (1v1, 3-4P FFA, Battle Royale)
  const curr = currentActiveSeats[0] ?? 0;
  const next = nextActiveSeat(seats, curr, direction);
  if (next === null) return { activeSeats: [] };
  const team = teamOfSeat(teams, next);
  return team
    ? { activeSeats: [next], activeTeamId: team.teamId }
    : { activeSeats: [next] };
}
