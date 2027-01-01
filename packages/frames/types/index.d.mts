export interface ScreenTransition {
  area: [number, number, number, number];
  target: string;
}

export interface FramesScreen {
  name: string;
  path: string;
  transitions?: ScreenTransition[];
}

type EncodedScreen = Omit<FramesScreen, 'path'> & { image: Uint8Array; path?: never };

export interface FrameDevice {
  screen(): string;
  screencap(): ArrayBuffer;
  /** `region` is the zero-based transition index in the current screen, or null on a miss. */
  point(x: number, y: number): { from: string; to: string; matched: boolean; moved: boolean; region: number | null };
}

export function createFrameDevice(screens: readonly (FramesScreen | EncodedScreen)[]): FrameDevice;
