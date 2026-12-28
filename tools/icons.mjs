// Deep teal & brilliant-cyan Chess Brilliant emblem icon (distinct from Chess Master emerald-gold).
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function number(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([number(data.length), input, number(crc32(input))]);
}

mkdirSync('icons', { recursive: true });
for (const n of [180, 192, 512]) {
  const data = Buffer.alloc((n * 3 + 1) * n);
  const cx = n / 2, cy = n / 2;
  const rOuter = n * 0.42;
  const rDisc = n * 0.375;
  const rRingOut = n * 0.315;
  const rRingIn = n * 0.29;
  const borderPad = n * 0.055;
  const borderThick = n * 0.022;

  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);

      // Deep teal-slate 2x2 chess-square backdrop
      const sqTone = ((x >= cx) !== (y >= cy)) ? 0x133b3a : 0x0f2e2d;
      let color = sqTone;

      const inOuterX = x >= borderPad && x <= n - borderPad;
      const inOuterY = y >= borderPad && y <= n - borderPad;
      const onFrameX = (x >= borderPad && x <= borderPad + borderThick) || (x >= n - borderPad - borderThick && x <= n - borderPad);
      const onFrameY = (y >= borderPad && y <= borderPad + borderThick) || (y >= n - borderPad - borderThick && y <= n - borderPad);
      if ((onFrameX && inOuterY) || (onFrameY && inOuterX)) {
        color = 0x26a69a;
      }

      if (dist <= rOuter) {
        color = dy < 0 ? 0x4dd0c8 : 0x1e968f;
        if (dist <= rDisc) {
          color = 0x123837;
          if (dist <= rRingOut && dist >= rRingIn) {
            color = 0x43c6be;
          } else if (dist < rRingIn) {
            // Stylized "!!" brilliant double-exclamation + subtle diamond sparkle
            const nx = dx / n;
            const ny = dy / n;
            const bar1 = Math.abs(nx + 0.062) < 0.030 && ny > -0.175 && ny < 0.055;
            const dot1 = Math.hypot(nx + 0.062, ny - 0.125) < 0.032;
            const bar2 = Math.abs(nx - 0.062) < 0.030 && ny > -0.175 && ny < 0.055;
            const dot2 = Math.hypot(nx - 0.062, ny - 0.125) < 0.032;
            const spark = (Math.abs(nx) + Math.abs(ny + 0.215)) < 0.034;
            if (bar1 || dot1 || bar2 || dot2 || spark) {
              color = 0xcffaf6;
            }
          }
        }
      }
      data.writeUIntBE(color, y * (n * 3 + 1) + 1 + x * 3, 3);
    }
  }
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([number(n), number(n), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(data)),
    chunk('IEND', Buffer.alloc(0))
  ]);
  writeFileSync('icons/app-' + n + '.png', png);
}
