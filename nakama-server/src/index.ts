import {
  deleteUserDeck,
  listUserDecks,
  resolveDeckSelection,
  saveUserDeck,
} from "./deck-service.js";
import {
  matchInit,
  matchJoin,
  matchJoinAttempt,
  matchLeave,
  matchLoop,
  matchSignal,
  matchTerminate,
} from "./match-handler.js";
import { listInstalledPacksSummary, loadPack } from "./pack-registry.js";
import {
  buildMatchReplayFrames,
  getMatchReplay,
  listUserReplays,
} from "./replay-service.js";
import {
  createPrivateRoom,
  createTeamSeries,
  getPrivateRoom,
  getTeamSeries,
  joinPrivateRoom,
  joinTeamSeries,
  rematchPrivateRoom,
} from "./room-service.js";

function requireUserId(ctx: nkruntime.Context): string {
  if (!ctx.userId) throw new Error("UNAUTHENTICATED");
  return ctx.userId;
}

function parseJsonPayload(payload: string): Record<string, unknown> {
  if (!payload || payload.trim() === "") return {};
  return JSON.parse(payload) as Record<string, unknown>;
}

function rpcOk(value: unknown): string {
  return JSON.stringify({ ok: true, value });
}

function rpcErr(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return JSON.stringify({ ok: false, error: message });
}

export const rpcHealth: nkruntime.RpcFunction = (_ctx, _logger, nk) => {
  try {
    const packs = listInstalledPacksSummary(nk);
    return rpcOk({
      service: "multi-tcg-platform",
      protocolVersion: "tcg-platform-v1",
      packCount: packs.length,
      packs: packs.map((p) => `${p.packId}@${p.packVersion}`),
    });
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcListPacks: nkruntime.RpcFunction = (_ctx, _logger, nk) => {
  try {
    return rpcOk({ packs: listInstalledPacksSummary(nk) });
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcGetPack: nkruntime.RpcFunction = (
  _ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    const packId = String(body.packId ?? "");
    const pack = loadPack(nk, packId);
    return rpcOk(JSON.parse(pack.clientPackJson));
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcRoomCreate: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    const room = createPrivateRoom(
      nk,
      requireUserId(ctx),
      ctx.username || "Player 1",
      body as never,
    );
    return rpcOk(room);
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcRoomJoin: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    const room = joinPrivateRoom(
      nk,
      requireUserId(ctx),
      ctx.username || "Player",
      body as never,
    );
    return rpcOk(room);
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcRoomStatus: nkruntime.RpcFunction = (
  _ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(getPrivateRoom(nk, String(body.roomCode ?? "")));
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcRoomRematch: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(
      rematchPrivateRoom(nk, requireUserId(ctx), String(body.roomCode ?? "")),
    );
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcSeriesCreate: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(createTeamSeries(nk, requireUserId(ctx), body as never));
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcSeriesJoin: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(joinTeamSeries(nk, requireUserId(ctx), body as never));
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcSeriesStatus: nkruntime.RpcFunction = (
  _ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(getTeamSeries(nk, String(body.seriesCode ?? "")));
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcDeckSave: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(saveUserDeck(nk, requireUserId(ctx), body as never));
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcDeckList: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    const packId = typeof body.packId === "string" ? body.packId : undefined;
    return rpcOk({ decks: listUserDecks(nk, requireUserId(ctx), packId) });
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcDeckDelete: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    return rpcOk(
      deleteUserDeck(
        nk,
        requireUserId(ctx),
        String(body.packId ?? ""),
        String(body.deckId ?? ""),
      ),
    );
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcReplayList: nkruntime.RpcFunction = (ctx, _logger, nk) => {
  try {
    return rpcOk({ replays: listUserReplays(nk, requireUserId(ctx)) });
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcReplayGet: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    const replay = getMatchReplay(
      nk,
      requireUserId(ctx),
      String(body.replayId ?? ""),
    );
    if (!replay) return rpcErr("REPLAY_NOT_FOUND");
    return rpcOk(replay);
  } catch (err) {
    return rpcErr(err);
  }
};

export const rpcReplayFrames: nkruntime.RpcFunction = (
  ctx,
  _logger,
  nk,
  payload,
) => {
  try {
    const body = parseJsonPayload(payload);
    const replayId = String(body.replayId ?? "");
    const seatIdx =
      typeof body.viewerSeat === "number" &&
      Number.isInteger(body.viewerSeat) &&
      body.viewerSeat >= 0
        ? body.viewerSeat
        : -1;
    const viewer =
      seatIdx >= 0
        ? ({ kind: "seat", seatIndex: seatIdx } as const)
        : ({ kind: "spectator" } as const);
    return rpcOk(
      buildMatchReplayFrames(nk, requireUserId(ctx), replayId, viewer),
    );
  } catch (err) {
    return rpcErr(err);
  }
};

export const matchmakerMatched: nkruntime.MatchmakerMatchedFunction = (
  _ctx,
  _logger,
  nk,
  matches,
) => {
  const firstProps = matches[0]?.properties ?? {};
  const packId = String(firstProps.packId ?? "demo-elements");
  const formatId = String(firstProps.formatId ?? "demo-1v1");
  const seats = matches.map((m, idx) => {
    const props = m.properties ?? {};
    const presetId =
      typeof props.presetId === "string" ? props.presetId : undefined;
    const deckId = typeof props.deckId === "string" ? props.deckId : undefined;
    const deck = resolveDeckSelection(nk, m.presence.userId, packId, formatId, {
      ...(presetId ? { presetId } : {}),
      ...(deckId ? { deckId } : {}),
    });
    return {
      seatIndex: idx,
      userId: m.presence.userId,
      displayName: m.presence.username || `Player ${idx + 1}`,
      isBot: false,
      deck,
    };
  });

  const entropy = nk.sha256Hash(`${nk.uuidv4()}:${nk.uuidv4()}:${Date.now()}`);
  return nk.matchCreate("tcg_authoritative_match", {
    packId,
    formatId,
    roomCode: "",
    roomMode: "multiplayer",
    hostUserId: seats[0]?.userId ?? "",
    randomSeed: entropy,
    seats,
  });
};

export const authoritativeMatchHandler = {
  matchInit,
  matchJoinAttempt,
  matchJoin,
  matchLeave,
  matchLoop,
  matchTerminate,
  matchSignal,
};
