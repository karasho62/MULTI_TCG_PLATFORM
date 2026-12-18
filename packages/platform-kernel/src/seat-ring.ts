import { fail, ok, type Outcome } from "./types.js";
import { isSafeNonNegativeInt } from "./json.js";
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
  for (const team of teams) if (team.seats.indexOf(seatIndex) >= 0) return team;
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
  const start = seatPosition(seats, currentSeat);
  if (start < 0) return null;
  const step = direction === "clockwise" ? 1 : -1;
  for (let offset = 1; offset <= n; offset++) {
    const candidateIdx = (start + offset * step + n * 2) % n;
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
  const pos = seatPosition(active, seatIndex);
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
  const start = seatPosition(seats, startSeat);
  if (start < 0) return [];
  const step = direction === "clockwise" ? 1 : -1;
  const out: number[] = [];
  const firstOffset = includeStart ? 0 : 1;
  for (let i = firstOffset; i < n + firstOffset; i++) {
    if (out.length >= n) break;
    const idx = (start + i * step + n * 2) % n;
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
  let maxLen = 0;
  for (let i = 0; i < teams.length; i++) {
    const len = teams[i]!.seats.length;
    if (len > maxLen) maxLen = len;
  }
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
    let currentTeamIdx = -1;
    for (let i = 0; i < teams.length; i++) {
      const teamSeats = teams[i]!.seats;
      for (let j = 0; j < currentActiveSeats.length; j++) {
        if (teamSeats.indexOf(currentActiveSeats[j]!) >= 0) {
          currentTeamIdx = i;
          break;
        }
      }
      if (currentTeamIdx >= 0) break;
    }
    const step = direction === "clockwise" ? 1 : -1;
    const baseIdx = Math.max(0, currentTeamIdx);
    for (let offset = 1; offset <= teams.length; offset++) {
      const nextIdx =
        (baseIdx + offset * step + teams.length * 2) % teams.length;
      const team = teams[nextIdx]!;
      const alive: number[] = [];
      for (let j = 0; j < team.seats.length; j++) {
        const s = team.seats[j]!;
        const st = findSeatByIndex(seats, s);
        if (st !== undefined && !st.eliminated) alive.push(s);
      }
      if (alive.length > 0) {
        return { activeSeats: alive, activeTeamId: team.teamId };
      }
    }
    return { activeSeats: [] };
  }

  if (schedule === "n_pattern_team") {
    const order = buildNPatternOrder(teams ?? []);
    if (!order.length) return { activeSeats: [] };
    const step = direction === "clockwise" ? 1 : -1;
    const curr = currentActiveSeats[0] ?? order[0] ?? 0;
    const pos = order.indexOf(curr);
    for (let offset = 1; offset <= order.length; offset++) {
      const candidate =
        order[
          (Math.max(0, pos) + offset * step + order.length * 2) % order.length
        ]!;
      const st = findSeatByIndex(seats, candidate);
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
  const curr = currentActiveSeats[0] ?? seats[0]?.seatIndex ?? 0;
  const next = nextActiveSeat(seats, curr, direction);
  if (next === null) return { activeSeats: [] };
  const team = teamOfSeat(teams, next);
  return team
    ? { activeSeats: [next], activeTeamId: team.teamId }
    : { activeSeats: [next] };
}

function seatPosition(seats: readonly SeatStatus[], index: number): number {
  for (let i = 0; i < seats.length; i++)
    if (seats[i]!.seatIndex === index) return i;
  return -1;
}
function findSeatByIndex(seats: readonly SeatStatus[], index: number) {
  return seats[seatPosition(seats, index)];
}
export function validateSeatRing(
  seats: readonly { seatIndex: number }[],
  teams?: readonly TeamConfig[],
): Outcome<true> {
  if (!seats.length) return fail("INVALID_SEAT_RING", "Empty ring");
  const assigned: Record<number, boolean> = Object.create(null);
  for (const seat of seats) {
    const id = seat.seatIndex;
    if (!isSafeNonNegativeInt(id) || assigned[id] !== undefined)
      return fail("INVALID_SEAT_RING", "Invalid or duplicate seat");
    assigned[id] = false;
  }
  for (const team of teams ?? []) {
    if (team.seats.indexOf(team.leaderSeat) < 0)
      return fail("INVALID_SEAT_RING", "Team must include its leader");
    for (const id of team.seats) {
      if (!isSafeNonNegativeInt(id) || assigned[id] !== false)
        return fail("INVALID_SEAT_RING", "Unknown or repeated team seat");
      assigned[id] = true;
    }
  }
  return ok(true);
}
