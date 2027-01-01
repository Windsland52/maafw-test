import type { PipelineEvent } from '../execution/index.mjs';
import type { remoteFramesActor } from '@windsland52/maafw-test/frames/remote';

/** Minimal entry point for a single-use process with an HTTP controller and no project agents. */
export function runControllerTask(options: {
  actor: ReturnType<typeof remoteFramesActor>;
  bundles: string[];
  entry: string;
  logDir?: string;
  ocrModelDir?: string;
  onEvent?: (event: PipelineEvent) => void;
}): Promise<number>;
