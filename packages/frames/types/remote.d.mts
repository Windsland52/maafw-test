export function remoteFramesActor(url: string, token: string, onError?: (error: Error) => void): {
  connect(): boolean;
  request_uuid(): string;
  get_features(): [];
  get_info(): string;
  screencap(): Promise<ArrayBuffer>;
  click(x: number, y: number): Promise<boolean>;
  swipe(x1: number, y1: number, x2: number, y2: number, duration: number): Promise<boolean>;
  shell(cmd: string, timeout: number): Promise<null>;
  inactive(): boolean;
};
