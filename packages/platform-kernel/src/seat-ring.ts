import { fail, ok, type Outcome, type SeatRingErrorCode } from "./types.js";
import { isPlainObject, isSafeNonNegativeInt } from "./json.js";
import type {
  FormatPolicy,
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
  const out: SeatStatus[] = [];
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i]!;
    if (!s.eliminated) out.push(s);
  }
  return out;
}

export function teamOfSeat(
  teams: readonly TeamConfig[] | undefined,
  seatIndex: number,
): TeamConfig | undefined {
  if (!teams) return undefined;
  for (let i = 0; i < teams.length; i++) {
    const team = teams[i]!;
    if (team.seats.indexOf(seatIndex) >= 0) return team;
  }
  return undefined;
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
  let activeCount = 0;
  let firstActive = -1;
  let secondActive = -1;
  let lastActive = -1;
  let prevBeforeTarget = -1;
  let afterTarget = -1;
  let foundTarget = false;
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i]!;
    if (s.eliminated) continue;
    activeCount++;
    if (firstActive < 0) firstActive = s.seatIndex;
    else if (secondActive < 0) secondActive = s.seatIndex;
    if (foundTarget && afterTarget < 0) {
      afterTarget = s.seatIndex;
    }
    if (!foundTarget && s.seatIndex === seatIndex) {
      foundTarget = true;
      prevBeforeTarget = lastActive;
    }
    lastActive = s.seatIndex;
  }
  if (!foundTarget || activeCount <= 1) return [];
  if (activeCount === 2) {
    return [seatIndex === firstActive ? secondActive : firstActive];
  }
  const left = prevBeforeTarget >= 0 ? prevBeforeTarget : lastActive;
  const right = afterTarget >= 0 ? afterTarget : firstActive;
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
  const seen: Record<number, boolean> = Object.create(null);
  const firstOffset = includeStart ? 0 : 1;
  for (let i = firstOffset; i < n + firstOffset; i++) {
    if (out.length >= n) break;
    const idx = (start + i * step + n * 2) % n;
    const seat = seats[idx];
    if (seat && !seat.eliminated && !seen[seat.seatIndex]) {
      seen[seat.seatIndex] = true;
      out.push(seat.seatIndex);
    }
  }
  return out;
}

/**
 * Builds the N-pattern cross-team turn order (e.g. A1 -> B1 -> A2 -> B2).
 */
export function buildNPatternOrder(teams: readonly TeamConfig[]): number[] {
  if (!Array.isArray(teams) || teams.length === 0) return [];
  let maxLen = 0;
  for (let i = 0; i < teams.length; i++) {
    const team = teams[i];
    if (!isPlainObject(team) || !Array.isArray(team.seats)) continue;
    const len = team.seats.length;
    if (len > maxLen) maxLen = len;
  }
  const order: number[] = [];
  const seen: Record<number, boolean> = Object.create(null);
  for (let slot = 0; slot < maxLen; slot++) {
    for (let ti = 0; ti < teams.length; ti++) {
      const team = teams[ti];
      if (!isPlainObject(team) || !Array.isArray(team.seats)) continue;
      const seat = team.seats[slot];
      if (seat !== undefined && !seen[seat]) {
        seen[seat] = true;
        order.push(seat);
      }
    }
  }
  return order;
}

function buildSeatMap(
  seats: readonly SeatStatus[],
): Record<number, SeatStatus> | null {
  if (seats.length <= 8) return null;
  const map: Record<number, SeatStatus> = Object.create(null);
  for (let i = 0; i < seats.length; i++) {
    const s = seats[i]!;
    map[s.seatIndex] = s;
  }
  return map;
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
    const seatMap = buildSeatMap(seats);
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
    const hasCurrent = currentTeamIdx >= 0;
    const baseIdx = hasCurrent ? currentTeamIdx : 0;
    const startOffset = hasCurrent ? 1 : 0;
    for (
      let offset = startOffset;
      offset < teams.length + startOffset;
      offset++
    ) {
      const nextIdx =
        (baseIdx + offset * step + teams.length * 2) % teams.length;
      const team = teams[nextIdx]!;
      const alive: number[] = [];
      for (let j = 0; j < team.seats.length; j++) {
        const s = team.seats[j]!;
        const st = seatMap ? seatMap[s] : findSeatByIndex(seats, s);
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
    const seatMap = buildSeatMap(seats);
    const step = direction === "clockwise" ? 1 : -1;
    const hasCurr = currentActiveSeats.length > 0;
    const pos = hasCurr ? order.indexOf(currentActiveSeats[0]!) : -1;
    const basePos = pos >= 0 ? pos : 0;
    const startOffset = pos >= 0 ? 1 : 0;
    for (
      let offset = startOffset;
      offset < order.length + startOffset;
      offset++
    ) {
      const candidate =
        order[(basePos + offset * step + order.length * 2) % order.length]!;
      const st = seatMap
        ? seatMap[candidate]
        : findSeatByIndex(seats, candidate);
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
  if (!seats.length) return { activeSeats: [] };
  const curr = currentActiveSeats[0];
  let next: number | null = null;
  if (curr !== undefined && seatPosition(seats, curr) >= 0) {
    next = nextActiveSeat(seats, curr, direction);
  } else {
    const first = seats[0]!;
    next = !first.eliminated
      ? first.seatIndex
      : nextActiveSeat(seats, first.seatIndex, direction);
  }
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
): Outcome<true, SeatRingErrorCode> {
  if (!Array.isArray(seats) || !seats.length) {
    return fail("INVALID_SEAT_RING", "Empty ring");
  }
  const assigned: Record<number, boolean> = Object.create(null);
  for (let i = 0; i < seats.length; i++) {
    const seat = seats[i];
    if (!isPlainObject(seat)) {
      return fail("INVALID_SEAT_RING", "Invalid seat entry");
    }
    const id = seat.seatIndex;
    if (!isSafeNonNegativeInt(id) || assigned[id] !== undefined)
      return fail("INVALID_SEAT_RING", "Invalid or duplicate seat");
    assigned[id] = false;
  }
  if (teams !== undefined && !Array.isArray(teams)) {
    return fail("INVALID_SEAT_RING", "Teams must be an array");
  }
  if (teams && teams.length > 0) {
    if (teams.length < 2) {
      return fail(
        "INVALID_SEAT_RING",
        "Teams configuration requires at least 2 teams",
      );
    }
    const seenTeamIds: Record<string, boolean> = Object.create(null);
    for (let t = 0; t < teams.length; t++) {
      const team = teams[t];
      if (
        !isPlainObject(team) ||
        !Array.isArray(team.seats) ||
        typeof team.teamId !== "string" ||
        team.teamId.length === 0 ||
        seenTeamIds[team.teamId]
      ) {
        return fail("INVALID_SEAT_RING", "Invalid or duplicate teamId");
      }
      seenTeamIds[team.teamId] = true;
      if (team.seats.indexOf(team.leaderSeat) < 0)
        return fail("INVALID_SEAT_RING", "Team must include its leader");
      for (let j = 0; j < team.seats.length; j++) {
        const id = team.seats[j]!;
        if (!isSafeNonNegativeInt(id) || assigned[id] !== false)
          return fail("INVALID_SEAT_RING", "Unknown or repeated team seat");
        assigned[id] = true;
      }
    }
    for (let i = 0; i < seats.length; i++) {
      if (assigned[seats[i]!.seatIndex] !== true) {
        return fail(
          "INVALID_SEAT_RING",
          "All seats must be assigned to a team",
        );
      }
    }
  }
  return ok(true);
}

/**
 * Validates that a format policy's roomKind, parallelBoards, turnSchedule, and teams
 * are consistent with the supplied seat ring.
 */
export function validateFormatSeatRing(
  policy: Pick<
    FormatPolicy,
    | "roomKind"
    | "seatCount"
    | "minSeats"
    | "parallelBoards"
    | "turnSchedule"
    | "teams"
  >,
  seats: readonly { seatIndex: number }[],
): Outcome<true, SeatRingErrorCode> {
  if (!isPlainObject(policy)) {
    return fail("INVALID_SEAT_RING", "Format policy must be an object");
  }
  const ring = validateSeatRing(seats, policy.teams);
  if (!ring.ok) return ring;
  for (let i = 0; i < seats.length; i++) {
    if (seats[i]!.seatIndex >= seats.length) {
      return fail(
        "INVALID_SEAT_RING",
        "Seat indices must form a dense 0..N-1 ring",
      );
    }
  }
  if (!isSafeNonNegativeInt(policy.seatCount) || policy.seatCount <= 0) {
    return fail(
      "INVALID_SEAT_RING",
      "Format seatCount must be a positive integer",
    );
  }
  if (
    policy.turnSchedule !== "alternating_seat" &&
    (!policy.teams || policy.teams.length < 2)
  ) {
    return fail(
      "INVALID_SEAT_RING",
      `turnSchedule '${policy.turnSchedule}' requires team configuration`,
    );
  }
  if (policy.roomKind === "team_series") {
    if (
      !isSafeNonNegativeInt(policy.parallelBoards) ||
      policy.parallelBoards <= 0 ||
      policy.parallelBoards * 2 !== policy.seatCount ||
      seats.length !== policy.seatCount
    ) {
      return fail(
        "INVALID_SEAT_RING",
        "team_series requires parallelBoards * 2 === seatCount matching seats",
      );
    }
  } else {
    const minSeats =
      policy.minSeats !== undefined ? policy.minSeats : policy.seatCount;
    if (
      !isSafeNonNegativeInt(minSeats) ||
      minSeats <= 0 ||
      minSeats > policy.seatCount ||
      seats.length < minSeats ||
      seats.length > policy.seatCount
    ) {
      return fail(
        "INVALID_SEAT_RING",
        `single_table requires seats (${seats.length}) within [${minSeats}..${policy.seatCount}]`,
      );
    }
  }
  return ok(true);
}
