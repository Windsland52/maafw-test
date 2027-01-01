import type { FramesScreen } from './index.mjs';

export interface ActorOp {
  op: 'click' | 'swipe' | 'touch_down' | 'touch_up' | 'shell' | 'screencap';
  screen: string;
  ok: boolean;
  moved: boolean;
  arg?: Record<string, string | number>;
  shot?: string;
  at: number;
}

export interface FramesActor {
  actor: {
    connect(): boolean;
    request_uuid(): string;
    get_features(): [];
    get_info(): string;
    screencap(): ArrayBuffer;
    click(x: number, y: number): boolean;
    swipe(x1: number, y1: number, x2: number, y2: number, duration: number): boolean;
    touch_down(contact: number, x: number, y: number, pressure: number): boolean;
    touch_up(contact: number): boolean;
    shell(cmd: string, timeout: number): null;
    inactive(): boolean;
  };
  screen(): string;
  ops(): ActorOp[];
  state(): Array<{ screen: string; at: number }>;
}

export function createFrameActor(screens: readonly FramesScreen[], shotsDir?: string): FramesActor;
