import type { FramesScreen } from '@windsland52/maafw-test/frames';
import type { ActorOp } from '@windsland52/maafw-test/frames/bench';

export interface PipelineEvent extends Record<string, unknown> {
  msg: string;
  at: number;
  text?: string | null;
}

export interface PipelineOptions {
  entry: string;
  bundles: string[];
  runtime?: { main: string; version: string };
  agents?: Array<{ childExec: string; childArgs?: string[]; cwd?: string; env?: Record<string, string>;
    identifier?: string; connectTimeoutMs?: number }>;
  ocrModelDir?: string;
  logDir?: string;
  allowMissingResources?: boolean;
  /** Synchronous, in framework event order. */
  onEvent?: (event: PipelineEvent) => void;
  device: { screens: FramesScreen[]; shotsDir?: string; url?: never; token?: never }
    | { url: string; token: string; screens?: never; shotsDir?: never };
}

export interface PipelineResult {
  engineOk: boolean;
  rawStatus: number;
  framework: string;
  resourceHash: string;
  taskId: string;
  nodes: string[];
  unavailable: Array<{ node: string; reason: string }>;
  unsupportedActions: string[];
  attemptCount: number;
  attempts: Array<{ node: string; hit: boolean | null; box?: number[] }>;
  executions: Array<{ taskId: string; node: string; actionId: string; action?: string; completed: boolean }>;
  transitions: Array<{ from: string; to: string; completed: boolean; list?: 'next' | 'on_error' }>;
  /** Available only with a local frame device. */
  operations?: ActorOp[];
  history?: Array<{ screen: string; at: number }>;
  final?: string;
}

export function executePipeline(options: PipelineOptions & { timeoutMs?: number }): Promise<PipelineResult>;
/** Requires a single-use child with an external timeout and explicit process exit. */
export function executePipelineInProcess(options: PipelineOptions): Promise<PipelineResult>;
