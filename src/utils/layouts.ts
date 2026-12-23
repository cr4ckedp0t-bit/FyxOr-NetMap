import type { LayoutMode, NetworkLink, NetworkNode } from '../types/network';

const MIN_SEP_X = 244;
const MIN_SEP_Y = 128;

export function resolveChipOverlaps(nodes: NetworkNode[], minSepX = MIN_SEP_X, minSepY = MIN_SEP_Y): NetworkNode[] {
  if (nodes.length <= 1) return nodes;

  const pos = nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));

  for (let pass = 0; pass < 48; pass++) {
    let moved = false;
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const a = pos[i];
        const b = pos[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);

        if (absX < minSepX && absY < minSepY) {
          moved = true;
          const overlapX = minSepX - absX;
          const overlapY = minSepY - absY;

          // Push apart along the axis with smaller penetration (or horizontally on tie)
          if (overlapX / minSepX <= overlapY / minSepY) {
            const dir = dx >= 0 ? 1 : -1;
            const shift = overlapX * 0.52 + 1;
            a.x -= dir * shift;
            b.x += dir * shift;
          } else {
            const dir = dy >= 0 ? 1 : -1;
            const shift = overlapY * 0.52 + 1;
            a.y -= dir * shift;
            b.y += dir * shift;
          }
        }
      }
    }
    if (!moved) break;
  }

  const map = new Map(pos.map((p) => [p.id, { x: Math.round(p.x), y: Math.round(p.y) }]));
  return nodes.map((n) => ({
    ...n,
    ...(map.get(n.id) ?? { x: n.x, y: n.y }),
  }));
}

export function applyTopologyLayout(
  nodes: NetworkNode[],
  links: NetworkLink[],
  mode: LayoutMode,
  width = 1600,
  height = 960
): NetworkNode[] {
  if (nodes.length === 0) return nodes;

  const dense = nodes.length >= 40;
  let laidOut: NetworkNode[];
  if (mode === 'hierarchical') {
    laidOut = computeHierarchicalLayout(nodes, links, width);
  } else if (mode === 'radial') {
    laidOut = computeRadialLayout(nodes, links, width, height);
  } else if (mode === 'subnet_grid') {
    laidOut = computeSubnetGridLayout(nodes, width);
  } else {
    laidOut = computeForceLayout(nodes, links, width, height);
  }

  return resolveChipOverlaps(laidOut, dense ? 214 : MIN_SEP_X, dense ? 112 : MIN_SEP_Y);
}

function findRootNodeId(nodes: NetworkNode[], links: NetworkLink[]): string {
  const priorityRoles = ['cloud_gateway', 'firewall', 'router', 'switch', 'load_balancer'];
  const degreeMap = new Map<string, number>();
  for (const n of nodes) degreeMap.set(n.id, 0);
  for (const l of links) {
    degreeMap.set(l.source, (degreeMap.get(l.source) ?? 0) + 1);
    degreeMap.set(l.target, (degreeMap.get(l.target) ?? 0) + 1);
  }

  let best = nodes[0];
  let bestScore = -1;

  for (const n of nodes) {
    const roleIdx = priorityRoles.indexOf(n.role);
    const roleWeight = roleIdx === -1 ? 0 : (priorityRoles.length - roleIdx) * 10;
    const score = roleWeight + (degreeMap.get(n.id) ?? 0);
    if (score > bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best.id;
}

function computeBfsLevels(nodes: NetworkNode[], links: NetworkLink[]): {
  levels: Map<string, number>;
  parents: Map<string, string[]>;
} {
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const l of links) {
    adj.get(l.source)?.push(l.target);
    adj.get(l.target)?.push(l.source);
  }

  const rootId = findRootNodeId(nodes, links);
  const levels = new Map<string, number>();
  const parents = new Map<string, string[]>();
  const queue: string[] = [rootId];
  levels.set(rootId, 0);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curLevel = levels.get(cur) ?? 0;
    for (const next of adj.get(cur) ?? []) {
      if (!levels.has(next)) {
        levels.set(next, curLevel + 1);
        parents.set(next, [cur]);
        queue.push(next);
      } else if (levels.get(next) === curLevel + 1) {
        parents.get(next)?.push(cur);
      }
    }
  }

  const maxLevel = Math.max(0, ...Array.from(levels.values()));
  for (const n of nodes) {
    if (!levels.has(n.id)) {
      levels.set(n.id, maxLevel + 1);
    }
  }
  return { levels, parents };
}

function computeHierarchicalLayout(
  nodes: NetworkNode[],
  links: NetworkLink[],
  width: number
): NetworkNode[] {
  const { levels, parents } = computeBfsLevels(nodes, links);
  const byLevel = new Map<number, NetworkNode[]>();
  for (const n of nodes) {
    const lvl = levels.get(n.id) ?? 0;
    const arr = byLevel.get(lvl) ?? [];
    arr.push(n);
    byLevel.set(lvl, arr);
  }

  const sortedLevels = Array.from(byLevel.keys()).sort((a, b) => a - b);
  const dense = nodes.length >= 40;
  const xSpacing = dense ? 222 : 250;
  const subRowGap = dense ? 120 : 140;
  const levelGap = dense ? 168 : 160;
  // Cap nodes per visual row so large topologies wrap into a screen-proportioned rectangle instead of an ultra-wide ribbon
  const maxPerRow = dense ? Math.max(8, Math.min(12, Math.ceil(Math.sqrt(nodes.length * 1.35)))) : 12;

  const coords = new Map<string, { x: number; y: number }>();
  let cursorY = 100;

  sortedLevels.forEach((lvl) => {
    const group = byLevel.get(lvl) ?? [];
    // Order by parent X barycenter first, then subnet, then IP to reduce link crossings
    group.sort((a, b) => {
      const aParents = parents.get(a.id) ?? [];
      const bParents = parents.get(b.id) ?? [];
      const aBary =
        aParents.length > 0
          ? aParents.reduce((s, pid) => s + (coords.get(pid)?.x ?? width / 2), 0) / aParents.length
          : width / 2;
      const bBary =
        bParents.length > 0
          ? bParents.reduce((s, pid) => s + (coords.get(pid)?.x ?? width / 2), 0) / bParents.length
          : width / 2;
      if (Math.abs(aBary - bBary) > 1) return aBary - bBary;
      return a.subnet.localeCompare(b.subnet) || a.ip.localeCompare(b.ip);
    });

    const subRows = Math.max(1, Math.ceil(group.length / maxPerRow));
    const perRow = Math.ceil(group.length / subRows);

    for (let r = 0; r < subRows; r++) {
      const rowNodes = group.slice(r * perRow, (r + 1) * perRow);
      const totalW = (rowNodes.length - 1) * xSpacing;
      const startX = width / 2 - totalW / 2;
      const y = cursorY + r * subRowGap;

      rowNodes.forEach((node, idx) => {
        coords.set(node.id, {
          x: Math.round(startX + idx * xSpacing),
          y: Math.round(y),
        });
      });
    }

    cursorY += (subRows - 1) * subRowGap + levelGap;
  });

  return nodes.map((n) => ({
    ...n,
    ...(coords.get(n.id) ?? { x: n.x, y: n.y }),
  }));
}

function computeRadialLayout(
  nodes: NetworkNode[],
  links: NetworkLink[],
  width: number,
  height: number
): NetworkNode[] {
  const { levels } = computeBfsLevels(nodes, links);
  const byLevel = new Map<number, NetworkNode[]>();
  for (const n of nodes) {
    const lvl = levels.get(n.id) ?? 0;
    const arr = byLevel.get(lvl) ?? [];
    arr.push(n);
    byLevel.set(lvl, arr);
  }

  const cx = width / 2;
  const cy = height / 2;
  const coords = new Map<string, { x: number; y: number }>();

  let prevRadius = 0;
  Array.from(byLevel.keys())
    .sort((a, b) => a - b)
    .forEach((lvl) => {
      const group = byLevel.get(lvl) ?? [];
      if (lvl === 0 && group.length === 1) {
        coords.set(group[0].id, { x: Math.round(cx), y: Math.round(cy) });
        prevRadius = 0;
        return;
      }
      // Guarantee enough circumference so adjacent chips never collide
      const minCircumferenceRadius = (group.length * 235) / (Math.PI * 2);
      const radius = Math.max(prevRadius + 195, minCircumferenceRadius, 210);
      prevRadius = radius;

      group.sort((a, b) => a.subnet.localeCompare(b.subnet) || a.hostname.localeCompare(b.hostname));
      group.forEach((node, idx) => {
        const angle = (idx / group.length) * Math.PI * 2 - Math.PI / 2;
        coords.set(node.id, {
          x: Math.round(cx + Math.cos(angle) * radius),
          y: Math.round(cy + Math.sin(angle) * radius),
        });
      });
    });

  return nodes.map((n) => ({
    ...n,
    ...(coords.get(n.id) ?? { x: n.x, y: n.y }),
  }));
}

function computeSubnetGridLayout(nodes: NetworkNode[], width: number): NetworkNode[] {
  const groups = new Map<string, NetworkNode[]>();
  for (const n of nodes) {
    const key = n.subnet || 'Unassigned';
    const arr = groups.get(key) ?? [];
    arr.push(n);
    groups.set(key, arr);
  }

  const sortedZones = Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));
  const dense = nodes.length >= 40;
  const xGap = dense ? 222 : 250;
  const yGap = dense ? 124 : 148;
  const zonePadX = 160;
  const zonePadY = 120;

  // Arrange subnet zones in a balanced multi-column grid instead of a single tall vertical column
  const zoneCols =
    sortedZones.length <= 2 ? sortedZones.length : Math.min(3, Math.ceil(Math.sqrt(sortedZones.length * 1.25)));

  const zoneLayouts = sortedZones.map(([, group]) => {
    group.sort((a, b) => a.ip.localeCompare(b.ip));
    const colsPerZone = Math.min(group.length, dense ? Math.max(3, Math.min(5, Math.ceil(Math.sqrt(group.length * 1.2)))) : 4);
    const rows = Math.ceil(group.length / Math.max(1, colsPerZone));
    const zoneW = Math.max(1, colsPerZone - 1) * xGap + 220;
    const zoneH = Math.max(1, rows - 1) * yGap + 120;
    return { group, colsPerZone, rows, zoneW, zoneH };
  });

  const coords = new Map<string, { x: number; y: number }>();
  let cursorY = 120;

  for (let i = 0; i < zoneLayouts.length; i += zoneCols) {
    const rowZones = zoneLayouts.slice(i, i + zoneCols);
    const totalRowW =
      rowZones.reduce((sum, z) => sum + z.zoneW, 0) + Math.max(0, rowZones.length - 1) * zonePadX;
    let cursorX = width / 2 - totalRowW / 2;
    let maxRowH = 0;

    for (const zone of rowZones) {
      zone.group.forEach((node, idx) => {
        const col = idx % zone.colsPerZone;
        const row = Math.floor(idx / zone.colsPerZone);
        coords.set(node.id, {
          x: Math.round(cursorX + 110 + col * xGap),
          y: Math.round(cursorY + row * yGap),
        });
      });
      cursorX += zone.zoneW + zonePadX;
      if (zone.zoneH > maxRowH) maxRowH = zone.zoneH;
    }

    cursorY += maxRowH + zonePadY;
  }

  return nodes.map((n) => ({
    ...n,
    ...(coords.get(n.id) ?? { x: n.x, y: n.y }),
  }));
}

function computeForceLayout(
  nodes: NetworkNode[],
  links: NetworkLink[],
  width: number,
  height: number
): NetworkNode[] {
  const pos = nodes.map((n, i) => {
    const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2;
    return {
      id: n.id,
      subnet: n.subnet,
      x: width / 2 + Math.cos(angle) * 340,
      y: height / 2 + Math.sin(angle) * 240,
      vx: 0,
      vy: 0,
    };
  });

  const indexMap = new Map(pos.map((p, idx) => [p.id, idx]));
  const iterations = 140;
  const idealLinkLen = 255;

  for (let iter = 0; iter < iterations; iter++) {
    const cooling = 1 - iter / iterations;

    // Strong repulsion scaled for wide 192px chips
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const dx = pos[j].x - pos[i].x;
        const dy = (pos[j].y - pos[i].y) * 1.4;
        const distSq = Math.max(400, dx * dx + dy * dy);
        const dist = Math.sqrt(distSq);
        const force = (82000 / distSq) * cooling;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        pos[i].vx -= fx;
        pos[i].vy -= fy;
        pos[j].vx += fx;
        pos[j].vy += fy;
      }
    }

    // Spring attraction along links
    for (const link of links) {
      const si = indexMap.get(link.source);
      const ti = indexMap.get(link.target);
      if (si === undefined || ti === undefined) continue;
      const dx = pos[ti].x - pos[si].x;
      const dy = pos[ti].y - pos[si].y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const delta = (dist - idealLinkLen) * 0.055 * cooling;
      const fx = (dx / dist) * delta;
      const fy = (dy / dist) * delta;
      pos[si].vx += fx;
      pos[si].vy += fy;
      pos[ti].vx -= fx;
      pos[ti].vy -= fy;
    }

    // Gentle centering gravity
    for (const p of pos) {
      p.vx += (width / 2 - p.x) * 0.01 * cooling;
      p.vy += (height / 2 - p.y) * 0.01 * cooling;
      p.x += p.vx * 0.55;
      p.y += p.vy * 0.55;
      p.vx *= 0.65;
      p.vy *= 0.65;
    }
  }

  const resultMap = new Map(pos.map((p) => [p.id, { x: Math.round(p.x), y: Math.round(p.y) }]));
  return nodes.map((n) => ({
    ...n,
    ...(resultMap.get(n.id) ?? { x: n.x, y: n.y }),
  }));
}
