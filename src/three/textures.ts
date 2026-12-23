import * as THREE from 'three';
import type { NetworkNode } from '../types/network';
import { ROLE_CHIP_STYLES, ROLE_LABELS, STATUS_META } from '../components/DeviceIcon';

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function createFloorGridTexture(isDark: boolean, maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = isDark ? '#0b111b' : '#e6ecf4';
  ctx.fillRect(0, 0, size, size);

  // Subtle architectural raised-floor slab variation
  const tile = size / 4;
  for (let gx = 0; gx < 4; gx++) {
    for (let gy = 0; gy < 4; gy++) {
      const shade = (gx + gy) % 2 === 0;
      ctx.fillStyle = isDark
        ? shade
          ? 'rgba(20, 30, 46, 0.55)'
          : 'rgba(13, 20, 32, 0.55)'
        : shade
          ? 'rgba(241, 245, 249, 0.7)'
          : 'rgba(226, 232, 240, 0.7)';
      ctx.fillRect(gx * tile + 2, gy * tile + 2, tile - 4, tile - 4);
    }
  }

  // Fine seam lines
  ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(15, 23, 42, 0.12)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    const p = i * tile;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Precision corner bolts / crosshairs on main intersection
  ctx.fillStyle = isDark ? 'rgba(34, 211, 238, 0.42)' : 'rgba(14, 116, 144, 0.35)';
  ctx.fillRect(tile * 2 - 5, tile * 2 - 1, 10, 2);
  ctx.fillRect(tile * 2 - 1, tile * 2 - 5, 2, 10);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.62)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.28)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createRackFrontTexture(accentHex: string, statusHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 512);

  // Outer bezel frame
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, 244, 500);

  // 10 Server / Blade units
  for (let u = 0; u < 10; u++) {
    const y = 20 + u * 47;
    ctx.fillStyle = u % 2 === 0 ? '#182235' : '#131c2e';
    ctx.fillRect(16, y, 224, 39);

    ctx.strokeStyle = '#293548';
    ctx.lineWidth = 2;
    ctx.strokeRect(16, y, 224, 39);

    // Ventilation / drive slots
    ctx.fillStyle = '#090e17';
    for (let s = 0; s < 6; s++) {
      ctx.fillRect(26 + s * 22, y + 8, 15, 23);
    }

    // Activity LEDs
    ctx.fillStyle = u === 1 ? statusHex : accentHex;
    ctx.fillRect(168, y + 12, 12, 6);
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(186, y + 12, 6, 6);
    ctx.fillStyle = u % 3 === 0 ? '#38bdf8' : '#64748b';
    ctx.fillRect(198, y + 12, 6, 6);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(168, y + 23, 56, 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createScreenDisplayTexture(
  title: string,
  subtitle: string,
  accentHex: string
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#070d18';
  ctx.fillRect(0, 0, 512, 320);

  // Top header bar
  ctx.fillStyle = '#111b2e';
  ctx.fillRect(0, 0, 512, 42);
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 40, 512, 3);

  ctx.font = 'bold 20px monospace';
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(title.slice(0, 24), 18, 28);

  // Simulated terminal / telemetry bars
  ctx.font = '15px monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(subtitle.slice(0, 34), 18, 76);

  for (let i = 0; i < 5; i++) {
    const y = 104 + i * 38;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(18, y, 476, 26);
    ctx.fillStyle = i === 0 ? accentHex : '#38bdf8';
    const barW = 140 + ((i * 83 + title.length * 29) % 280);
    ctx.fillRect(22, y + 5, barW, 16);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createDeviceSignTexture(
  node: NetworkNode,
  isDark: boolean,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  const roleStyle = ROLE_CHIP_STYLES[node.role];
  const statusMeta = STATUS_META[node.status];
  const accent = roleStyle.accentHex;
  const statusColor = statusMeta.strokeColor;

  ctx.clearRect(0, 0, 512, 256);

  // Card backing
  roundRectPath(ctx, 8, 8, 496, 240, 18);
  ctx.fillStyle = isDark ? 'rgba(9, 14, 24, 0.94)' : 'rgba(255, 255, 255, 0.96)';
  ctx.fill();

  ctx.lineWidth = 4;
  ctx.strokeStyle = accent;
  ctx.stroke();

  // Top accent strip
  ctx.fillStyle = accent;
  ctx.fillRect(26, 24, 8, 128);

  // Role + Status pill badges
  ctx.font = 'bold 20px sans-serif';
  ctx.fillStyle = accent;
  ctx.fillText(ROLE_LABELS[node.role].toUpperCase(), 48, 44);

  const statusText = statusMeta.label.toUpperCase();
  ctx.font = 'bold 18px monospace';
  const statusWidth = ctx.measureText(statusText).width + 24;
  roundRectPath(ctx, 486 - statusWidth, 22, statusWidth, 32, 8);
  ctx.fillStyle = statusColor;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(statusText, 486 - statusWidth + 12, 44);

  // Hostname
  ctx.font = 'bold 34px sans-serif';
  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  const hostText = node.hostname.length > 20 ? `${node.hostname.slice(0, 19)}…` : node.hostname;
  ctx.fillText(hostText, 48, 92);

  // IP & Subnet
  ctx.font = 'bold 25px monospace';
  ctx.fillStyle = isDark ? '#38bdf8' : '#0369a1';
  ctx.fillText(node.ip, 48, 132);

  ctx.font = '19px monospace';
  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  const subText = `${node.subnet}${node.vlan ? ` · ${node.vlan}` : ''}`;
  ctx.fillText(subText.slice(0, 38), 48, 164);

  // Divider
  ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(15, 23, 42, 0.14)';
  ctx.fillRect(26, 182, 460, 2);

  // Bottom telemetry line (services & latency)
  const svcList = node.services
    .slice(0, 3)
    .map((s) => `${s.port}/${s.service}`)
    .join('  ');
  const latencyText =
    typeof node.latencyMs === 'number' ? `${node.latencyMs.toFixed(1)} ms` : 'no ping';

  ctx.font = '18px monospace';
  ctx.fillStyle = isDark ? '#cbd5e1' : '#334155';
  ctx.fillText((svcList || 'No advertised ports').slice(0, 32), 26, 220);

  ctx.textAlign = 'right';
  ctx.fillStyle = typeof node.latencyMs === 'number' ? '#10b981' : '#94a3b8';
  ctx.fillText(latencyText, 486, 220);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export function createSubnetZoneTexture(
  subnet: string,
  vlan: string | undefined,
  nodeCount: number,
  accentHex: string,
  isDark: boolean,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  roundRectPath(ctx, 4, 4, 504, 120, 12);
  ctx.fillStyle = isDark ? 'rgba(11, 18, 30, 0.9)' : 'rgba(248, 250, 252, 0.92)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  ctx.fillStyle = accentHex;
  ctx.fillRect(20, 22, 10, 84);

  ctx.font = 'bold 34px monospace';
  ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
  ctx.fillText(subnet.slice(0, 22), 44, 58);

  ctx.font = '22px sans-serif';
  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  const detail = `${vlan ? `${vlan} · ` : ''}${nodeCount} host${nodeCount === 1 ? '' : 's'}`;
  ctx.fillText(detail.slice(0, 36), 44, 96);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export function createTierLabelTexture(
  tierCode: string,
  title: string,
  nodeCount: number,
  accentHex: string,
  isDark: boolean,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  roundRectPath(ctx, 4, 4, 504, 120, 8);
  ctx.fillStyle = isDark ? 'rgba(6, 15, 29, 0.92)' : 'rgba(248, 250, 252, 0.95)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  ctx.fillStyle = accentHex;
  ctx.fillRect(18, 20, 10, 88);

  ctx.font = 'bold 20px monospace';
  ctx.fillStyle = accentHex;
  ctx.fillText(tierCode.toUpperCase(), 42, 46);

  ctx.font = 'bold 30px sans-serif';
  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  ctx.fillText(title.slice(0, 24), 42, 86);

  ctx.textAlign = 'right';
  ctx.font = 'bold 22px monospace';
  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  ctx.fillText(`${nodeCount} ${nodeCount === 1 ? 'HOST' : 'HOSTS'}`, 484, 72);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export function createLayerDeckTexture(
  accentHex: string,
  isDark: boolean,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Translucent architectural blueprint glass backing
  ctx.fillStyle = isDark ? '#07172b' : '#e6f0fb';
  ctx.fillRect(0, 0, size, size);

  // Minor blueprint grid lines
  const step = size / 16;
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(30, 58, 138, 0.11)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 16; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Major 4x4 grid divisions tinted with the tier's accent
  ctx.strokeStyle = accentHex;
  ctx.globalAlpha = isDark ? 0.3 : 0.28;
  ctx.lineWidth = 2;
  for (let i = 1; i < 4; i++) {
    const p = (size / 4) * i;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Crisp inner perimeter drafting frame & corner alignment brackets
  ctx.globalAlpha = isDark ? 0.72 : 0.65;
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, size - 20, size - 20);

  ctx.globalAlpha = 1;
  ctx.fillStyle = accentHex;
  const bLen = 28;
  const bThick = 5;
  const corners: Array<[number, number, number, number]> = [
    [10, 10, 1, 1],
    [size - 10, 10, -1, 1],
    [10, size - 10, 1, -1],
    [size - 10, size - 10, -1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.fillRect(sx > 0 ? cx : cx - bLen, sy > 0 ? cy : cy - bThick, bLen, bThick);
    ctx.fillRect(sx > 0 ? cx : cx - bThick, sy > 0 ? cy : cy - bLen, bThick, bLen);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}



