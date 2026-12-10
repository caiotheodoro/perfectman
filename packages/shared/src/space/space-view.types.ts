import type {
  AgentBody,
  FurniModel,
  Presence,
  RoomAdjacency,
  RoomId,
  RoomModel,
  SpaceModel,
} from "./space.types.js";

/** One room as one agent sees it: plain arrays instead of maps, plus the computed stale flag. */
export type RoomView = Omit<RoomModel, "furni" | "occupants"> & {
  furni: FurniModel[];
  occupants: Presence[];
  /** `now - syncedAtWall > STALE_MS` at the read. A stale room yields no body commands. */
  stale: boolean;
};

/**
 * Per-agent pure projection of a `SpaceModel`, built once per pulse at its
 * boundary and carried on `EngineSnapshot.space?`. When absent every engine
 * path behaves as before (ADR-0018 decision 2).
 */
export type SpaceView = {
  agentId: string;
  /** Wall-clock ms of the read. */
  readAt: number;
  // eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents -- RoomId is an open string alias; "in_transit" is the documented non-room sentinel.
  where: RoomId | "in_transit";
  /** The room the agent is in. Absent while in transit. */
  room?: RoomView;
  self?: Presence;
  /** Rooms reachable from here, by travel time. */
  adjacency: RoomAdjacency[];
  body: AgentBody;
  /**
   * Set by the hotel's drama planner side on the views it hands out, only while drama is negotiated and on for the run
   * (act-contract.md NEG-2). Absent everywhere else, so a run without drama never carries the key and builds the prompts and
   * the decode grammar it always did.
   */
  drama?: true;
  /** The style lines of an authored beat that is near for this agent (the KB's runtime feed), carried to `BodyPerception.craft`. Absent unless a slim KB is configured. */
  craft?: string;
};

/**
 * What the engine needs from the sidecar's space driver. The frame-to-reducer
 * logic stays in `packages/hotel`; this is the seam
 * `engineSnapshotProjection` reads. Named here (lead resolution R1) so the
 * server never imports the hotel package.
 */
export interface SpaceMirror {
  /** The current model. Treat as read-only. */
  model(): SpaceModel;
  /** Projection for one agent at wall-clock `now`, or undefined if the agent is unknown to the mirror. */
  view(agentId: string, now: number): SpaceView | undefined;
}
