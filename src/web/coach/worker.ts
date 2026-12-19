import { scan } from "./scan.ts";
import type { GameRecord } from "../../domain/types.ts";

self.onmessage = ({ data }: MessageEvent<GameRecord[]>) => {
  for (const g of data) {
    try {
      self.postMessage(scan(g));
    } catch {
      self.postMessage(null);
    }
  }
  self.postMessage("done");
};
