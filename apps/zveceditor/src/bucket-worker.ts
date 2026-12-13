/// <reference lib="webworker" />
import { type TileJob, growTile } from "./bucket-tile";

/** The worker of the bucket: each tile it is given, the zone in it (see `growTile`), sent back. */
self.onmessage = (event: MessageEvent<TileJob>) => {
  self.postMessage(growTile(event.data));
};
