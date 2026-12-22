// Text and control sequences as Windows key presses. Kept apart from win32.js so it can be tested anywhere.
const SHIFT = 0x10, CTRL = 0x08;
const SEQUENCES = { '\u001b[A':{ vk:0x26 }, '\u001b[B':{ vk:0x28 }, '\u001b[C':{ vk:0x27 }, '\u001b[D':{ vk:0x25 }, '\u001b[Z':{ vk:9, char:9, ctrl:SHIFT } };
export const RETURN = { vk:13, scan:0x1c, char:13 };
// Ctrl+C and Shift+Tab act by themselves; anything else is followed by Return, as on a Mac.
export const actsAlone = text => text === '\u0003' || text === '\u001b[Z' || text === '\u001b';

export function toKeys(text) {
  const keys = [];
  const value = String(text).replace(/\r\n?/g, '\n');
  for (let i = 0; i < value.length; i++) {
    const sequence = SEQUENCES[value.slice(i, i + 3)];
    if (sequence) { keys.push(sequence); i += 2; continue; }
    const code = value.charCodeAt(i);
    // A line break is Ctrl+J: agents add a line for it, and a shell does not run what came before it.
    if (code === 10) keys.push({ vk:0x4a, char:10, ctrl:CTRL });
    else if (code === 3) keys.push({ vk:0x43, char:3, ctrl:CTRL });
    else if (code === 27 && value[i + 1] !== '[') keys.push({ vk:27, char:27 });
    else if (code === 27 || code >= 32) keys.push({ char:code });
    // Other control characters have no place in a message.
    else if (code === 9) keys.push({ char:32 });
  }
  return keys;
}
