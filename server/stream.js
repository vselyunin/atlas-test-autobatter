// One Server-Sent Events response. Writing to a stream that has ended or broken
// is a no-op, so a dead connection can never take the server down.
export function openEventStream(res, keepaliveMs) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    'x-accel-buffering': 'no',
  });
  res.on('error', () => {});
  const write = (text) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(text);
  };
  const keepalive = setInterval(() => write(': ping\n\n'), keepaliveMs);
  keepalive.unref?.();
  return {
    send: (msg) => write(`data: ${JSON.stringify(msg)}\n\n`),
    end() {
      clearInterval(keepalive);
      if (!res.writableEnded) res.end();
    },
  };
}
