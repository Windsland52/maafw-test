import type { FramesScreen } from './index.mjs';
import type { FramesActor } from './bench.mjs';

export function serveFrames(screens: readonly FramesScreen[], options?: { host?: string; shotsDir?: string }): Promise<{
  url: string;
  token: string;
  frames: FramesActor;
  close(): Promise<void>;
}>;
