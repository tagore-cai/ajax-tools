/** SSE 单行状态机的共享实现：批量 parseSseEvents 与增量 createSseParser 共用同一套字段语义 */
interface SseLineDecoder {
  acceptLine(line: string): void;
  finish(): void;
}

export function createSseLineDecoder(onEvent: (event: { event: string; data: string }) => void): SseLineDecoder {
  let eventName = 'message';
  let data: string[] = [];
  let firstLine = true;

  const flush = (): void => {
    if (data.length) onEvent({ event: eventName, data: data.join('\n') });
    eventName = 'message';
    data = [];
  };

  return {
    acceptLine(raw: string): void {
      let line = raw;
      if (firstLine) {
        firstLine = false;
        if (line.startsWith('\uFEFF')) line = line.slice(1);
      }
      if (!line) {
        flush();
        return;
      }
      if (line.startsWith(':')) return; // 注释 / keepalive
      const colon = line.indexOf(':');
      if (colon < 0) {
        // 无字段前缀的裸行按 data 处理
        data.push(line);
        return;
      }
      const field = line.slice(0, colon).trim();
      let value = line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') data.push(value);
      else if (field === 'event') eventName = value || 'message';
      // id / retry 与未知字段按协议忽略
    },
    finish(): void {
      flush();
    },
  };
}

export function createSseParser(onEvent: (event: { event: string; data: string }) => void) {
  const decoder = createSseLineDecoder(onEvent);
  let line = '';
  let skipLf = false;

  return {
    push(text: string) {
      for (const character of text) {
        if (skipLf) {
          skipLf = false;
          if (character === '\n') continue;
        }
        if (character === '\r' || character === '\n') {
          decoder.acceptLine(line);
          line = '';
          skipLf = character === '\r';
        } else line += character;
      }
    },
  };
}