import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

// A disposable native worker exits immediately after its last controller call.
// Keep no pooled fetch connections or background dispatcher alive at that point.
function post(url, token, args) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        agent: false,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        response.on('error', reject);
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error('device request failed: ' + response.statusCode));
          return;
        }
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks)));
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(args));
  });
}

/** 只依赖 HTTP 的 CustomController 适配器；不持有任务、帧路径或判据。 */
export function remoteFramesActor(url, token, onError) {
  const call = async (operation, args) => {
    try {
      const body = await post(new URL(url + '/v1/' + operation), token, args);
      if (operation === 'screencap') return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
      return JSON.parse(body.toString('utf8'));
    } catch (error) {
      onError?.(error);
      throw error;
    }
  };
  return {
    connect: () => true,
    request_uuid: () => 'custom-ctrl-0001',
    get_features: () => [],
    get_info: () => JSON.stringify({ type: 'custom' }),
    screencap: () => call('screencap', []),
    click: async (x, y) => call('click', [x, y]),
    swipe: async (x1, y1, x2, y2, duration) => call('swipe', [x1, y1, x2, y2, duration]),
    shell: async (command, timeout) => call('shell', [command, timeout]),
    inactive: () => true,
  };
}
