// A response may split UTF-8 or a JSON event between network chunks.
export async function readDifyEvents(body, apply) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trimStart().startsWith('data:')) {
          continue;
        }
        let event;
        try {
          event = JSON.parse(line.trimStart().slice(5));
        } catch {
          continue;
        }
        if (apply(event)) {
          return;
        }
      }
      if (done) {
        throw new Error('连接已结束，本轮尚未收到完整报告。');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
