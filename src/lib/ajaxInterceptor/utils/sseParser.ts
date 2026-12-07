export function createSseParser(onEvent: (event: { event: string; data: string }) => void) {
  let line = '';
  let skipLf = false;
  let first = true;
  let eventName = 'message';
  let data: string[] = [];

  function consumeLine() {
    if (!line) {
      if (data.length) onEvent({ event: eventName, data: data.join('\n') });
      eventName = 'message';
      data = [];
      return;
    }
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') eventName = value || 'message';
  }

  return {
    push(text: string) {
      for (const character of text) {
        if (first) {
          first = false;
          if (character === '\uFEFF') continue;
        }
        if (skipLf) {
          skipLf = false;
          if (character === '\n') continue;
        }
        if (character === '\r' || character === '\n') {
          consumeLine();
          line = '';
          skipLf = character === '\r';
        } else line += character;
      }
    },
  };
}
