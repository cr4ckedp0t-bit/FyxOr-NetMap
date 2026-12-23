import * as THREE from 'three';
import type { LinkType, NetworkNode, TopologyMap } from '../types/network';
import { ROLE_CHIP_STYLES } from '../components/DeviceIcon';
import {
  buildDeviceAssembly,
  type Device3DAssembly,
  type SharedDeviceResources,
} from './deviceModels';
import {
  createContactShadowTexture,
  createFloorGridTexture,
  createLayerDeckTexture,
  createSubnetZoneTexture,
  createTierLabelTexture,
} from './textures';

export type ThreeSceneMode = 'floor' | 'layers';

export interface WorldCollider {
  nodeId: string;
  x: number;
  z: number;
  radius: number;
}

export interface LinkPulseRoute {
  curve: THREE.CatmullRomCurve3;
  color: THREE.Color;
  speed: number;
  phase: number;
}

export interface LayerTierMeta {
  index: number;
  code: string;
  shortLabel: string;
  title: string;
  accent: string;
  y: number;
  count: number;
  slabW: number;
  slabD: number;
}

export interface BuiltTopologyWorld {
  root: THREE.Group;
  assemblies: Map<string, Device3DAssembly>;
  interactiveObjects: THREE.Object3D[];
  colliders: WorldCollider[];
  nodePositions: Map<string, THREE.Vector3>;
  spawnPosition: THREE.Vector3;
  spawnYaw: number;
  overviewTarget: THREE.Vector3;
  overviewCameraPos: THREE.Vector3;
  boundsRadius: number;
  layerTiers: LayerTierMeta[];
  setFocusedTier: (tierIndex: number | null) => void;
  packetMesh: THREE.InstancedMesh | null;
  packetRoutes: LinkPulseRoute[];
  updateAnimations: (elapsed: number, cameraPos: THREE.Vector3, selectedNodeId: string | null) => void;
  dispose: () => void;
}

const LINK_HEX: Record<LinkType, string> = {
  fiber: '#22d3ee',
  ethernet: '#34d399',
  trunk: '#fbbf24',
  tunnel: '#a78bfa',
  wireless: '#fb923c',
};

const SUBNET_ACCENTS = ['#22d3ee', '#10b981', '#818cf8', '#f59e0b', '#ec4899', '#14b8a6'];

function computeWalkablePositions(nodes: NetworkNode[]): Map<string, THREE.Vector3> {
  const positions = new Map<string, THREE.Vector3>();
  if (nodes.length === 0) return positions;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  // Scale 2D coordinates into walkable architectural meters
  const baseScale = Math.max(0.036, Math.min(0.065, 36 / Math.max(spanX, spanY)));
  const coords = nodes.map((n, idx) => {
    const jitterAngle = (idx * 2.39996) % (Math.PI * 2);
    const hasSpread = spanX > 5 || spanY > 5;
    const x = hasSpread ? (n.x - cx) * baseScale : Math.cos(jitterAngle) * (4.5 + idx * 0.6);
    const z = hasSpread ? (n.y - cy) * baseScale : Math.sin(jitterAngle) * (4.5 + idx * 0.6);
    return { id: n.id, x, z };
  });

  // Relaxation pass so every host has >= 6.4m walkway clearance
  const minDist = 6.4;
  for (let iter = 0; iter < 36; iter++) {
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const a = coords[i];
        const b = coords[j];
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let d2 = dx * dx + dz * dz;
        if (d2 < 0.0001) {
          dx = 0.1;
          dz = 0.05;
          d2 = dx * dx + dz * dz;
        }
        if (d2 < minDist * minDist) {
          const d = Math.sqrt(d2);
          const push = ((minDist - d) / d) * 0.5;
          a.x -= dx * push;
          a.z -= dz * push;
          b.x += dx * push;
          b.z += dz * push;
        }
      }
    }
  }

  // Re-center around origin
  let avgX = 0;
  let avgZ = 0;
  for (const c of coords) {
    avgX += c.x;
    avgZ += c.z;
  }
  avgX /= coords.length;
  avgZ /= coords.length;

  for (const c of coords) {
    positions.set(c.id, new THREE.Vector3(c.x - avgX, 0, c.z - avgZ));
  }
  return positions;
}

export interface BuildWorldOptions {
  forExport?: boolean;
  sceneMode?: ThreeSceneMode;
}

interface LayerTierSpec {
  code: string;
  shortLabel: string;
  title: string;
  accent: string;
  y: number;
}

const LAYER_TIERS: LayerTierSpec[] = [
  { code: 'TIER 01', shortLabel: 'L1 Endpoints', title: 'ENDPOINTS & IOT', accent: '#f59e0b', y: 0 },
  { code: 'TIER 02', shortLabel: 'L2 Compute', title: 'COMPUTE & DATA', accent: '#10b981', y: 7.2 },
  { code: 'TIER 03', shortLabel: 'L3 Core', title: 'CORE & SWITCHING', accent: '#818cf8', y: 14.4 },
  { code: 'TIER 04', shortLabel: 'L4 Edge', title: 'EDGE & WAN', accent: '#22d3ee', y: 21.6 },
];

function getNodeLayerTierIndex(role: NetworkNode['role']): number {
  switch (role) {
    case 'cloud_gateway':
    case 'firewall':
    case 'router':
      return 3;
    case 'switch':
    case 'load_balancer':
    case 'access_point':
      return 2;
    case 'server':
    case 'database':
    case 'storage':
      return 1;
    default:
      return 0;
  }
}

export function buildTopologyWorld(
  map: TopologyMap,
  isDark: boolean,
  maxAnisotropy: number,
  options: BuildWorldOptions = {}
): BuiltTopologyWorld {
  const forExport = Boolean(options.forExport);
  const sceneMode: ThreeSceneMode = options.sceneMode ?? 'floor';
  const root = new THREE.Group();
  root.name = `topology-world-${map.id}-${sceneMode}`;

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    texs.push(t);
    return t;
  };

  // Shared device material palette (distinct roughness/metalness contrast)
  const contactShadowTex = trackTex(createContactShadowTexture());
  const sharedDeviceResources: SharedDeviceResources = {
    contactShadowTex,
    isDark,
    maxAnisotropy,
    plinthMat: trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? '#1e293b' : '#475569',
        roughness: 0.86,
        metalness: 0.15,
      })
    ),
    darkChassisMat: trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? '#111827' : '#1e293b',
        roughness: 0.48,
        metalness: 0.62,
      })
    ),
    brushedSteelMat: trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? '#64748b' : '#94a3b8',
        roughness: 0.28,
        metalness: 0.85,
      })
    ),
    matteTrimMat: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#334155',
        roughness: 0.78,
        metalness: 0.2,
      })
    ),
  };

  // Shared link material cache
  const linkMatCache = new Map<LinkType, THREE.MeshStandardMaterial>();
  const getLinkMat = (type: LinkType): THREE.MeshStandardMaterial => {
    const existing = linkMatCache.get(type);
    if (existing) return existing;
    const hex = LINK_HEX[type] || '#38bdf8';
    const mat = trackMat(
      new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity: type === 'wireless' ? 0.45 : 0.72,
        roughness: 0.3,
        metalness: 0.2,
        transparent: type === 'wireless',
        opacity: type === 'wireless' ? 0.6 : 0.92,
      })
    );
    linkMatCache.set(type, mat);
    return mat;
  };

  const assemblies = new Map<string, Device3DAssembly>();
  const interactiveObjects: THREE.Object3D[] = [];
  const colliders: WorldCollider[] = [];
  const packetRoutes: LinkPulseRoute[] = [];
  const layerTiers: LayerTierMeta[] = [];
  let setFocusedTier: (tierIndex: number | null) => void = () => {};
  let nodePositions = new Map<string, THREE.Vector3>();
  let boundsRadius = 24;
  let spawnPosition = new THREE.Vector3(0, 1.72, 14);
  let spawnYaw = 0;
  let overviewTarget = new THREE.Vector3(0, 1.2, 0);
  let overviewCameraPos = new THREE.Vector3(0, 20, 26);

  if (sceneMode === 'layers') {
    // -------------------------------------------------------------------------
    // MODE B: 3D MULTI-TIER ARCHITECTURAL BLUEPRINT LAYER STACK
    // -------------------------------------------------------------------------
    const tierBuckets: NetworkNode[][] = [[], [], [], []];
    for (const node of map.nodes) {
      tierBuckets[getNodeLayerTierIndex(node.role)].push(node);
    }

    const spacingX = 6.4;
    const spacingZ = 6.0;
    let maxCols = 3;
    let maxRows = 2;
    for (const bucket of tierBuckets) {
      if (bucket.length === 0) continue;
      const cols = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(bucket.length * 1.35))));
      const rows = Math.ceil(bucket.length / cols);
      if (cols > maxCols) maxCols = cols;
      if (rows > maxRows) maxRows = rows;
    }

    const slabW = Math.max(22, maxCols * spacingX + 7.2);
    const slabD = Math.max(15.5, maxRows * spacingZ + 6.8);
    boundsRadius = Math.max(30, Math.hypot(slabW / 2, slabD / 2) + 14);

    // Subtle dark architectural base floor beneath Tier 0
    const baseFloorSpan = Math.max(240, boundsRadius * 5.2);
    const baseFloorTex = trackTex(createFloorGridTexture(isDark, maxAnisotropy));
    baseFloorTex.repeat.set(Math.round(baseFloorSpan / 5.7), Math.round(baseFloorSpan / 5.7));
    const baseFloor = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(baseFloorSpan, baseFloorSpan)),
      trackMat(
        new THREE.MeshStandardMaterial({
          map: baseFloorTex,
          roughness: 0.85,
          metalness: 0.12,
        })
      )
    );
    baseFloor.rotation.x = -Math.PI / 2;
    baseFloor.position.y = -0.24;
    baseFloor.receiveShadow = true;
    root.add(baseFloor);

    // 4 composite brushed-steel corner structural stanchions + ground anchor pedestals
    const towerTopY = LAYER_TIERS[LAYER_TIERS.length - 1].y;
    const towerHeight = towerTopY + 1.5;
    const colGeo = trackGeo(new THREE.CylinderGeometry(0.18, 0.22, towerHeight, 16));
    const anchorGeo = trackGeo(new THREE.CylinderGeometry(0.42, 0.52, 0.34, 16));
    const collarGeo = trackGeo(new THREE.CylinderGeometry(0.34, 0.34, 0.28, 16));
    const cornerOffsets: Array<[number, number]> = [
      [-slabW / 2 + 0.55, -slabD / 2 + 0.55],
      [slabW / 2 - 0.55, -slabD / 2 + 0.55],
      [-slabW / 2 + 0.55, slabD / 2 - 0.55],
      [slabW / 2 - 0.55, slabD / 2 - 0.55],
    ];
    for (const [cx, cz] of cornerOffsets) {
      const col = new THREE.Mesh(colGeo, sharedDeviceResources.brushedSteelMat);
      col.position.set(cx, towerHeight / 2 - 0.2, cz);
      const anchor = new THREE.Mesh(anchorGeo, sharedDeviceResources.plinthMat);
      anchor.position.set(cx, -0.06, cz);
      root.add(col, anchor);
    }

    // Track per-tier materials & link materials for instant zero-rebuild spotlighting
    const tierVisuals: Array<{
      slabMat: THREE.MeshStandardMaterial;
      edgeMat: THREE.LineBasicMaterial;
      plateMat: THREE.MeshBasicMaterial;
      plaqueMat: THREE.MeshBasicMaterial;
      collarMat: THREE.MeshStandardMaterial;
      baseSlabOpacity: number;
      assembliesInTier: Device3DAssembly[];
    }> = [];

    const layerConduits: Array<{
      mat: THREE.MeshStandardMaterial;
      baseOpacity: number;
      baseEmissive: number;
      tierA: number;
      tierB: number;
    }> = [];

    const nodeTierLookup = new Map<string, number>();

    // Build each architectural blueprint-grid glass tier slab and seat its devices
    for (let t = 0; t < LAYER_TIERS.length; t++) {
      const tier = LAYER_TIERS[t];
      const bucket = tierBuckets[t];
      layerTiers.push({
        index: t,
        code: tier.code,
        shortLabel: tier.shortLabel,
        title: tier.title,
        accent: tier.accent,
        y: tier.y,
        count: bucket.length,
        slabW,
        slabD,
      });

      const deckTex = trackTex(createLayerDeckTexture(tier.accent, isDark, maxAnisotropy));
      const baseSlabOpacity = t === 0 ? 0.96 : isDark ? 0.46 : 0.52;
      const slabMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: deckTex,
          roughness: 0.28,
          metalness: 0.22,
          transparent: true,
          opacity: baseSlabOpacity,
          depthWrite: t === 0,
        })
      );
      const slabMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(slabW, 0.18, slabD)), slabMat);
      slabMesh.position.set(0, tier.y - 0.09, 0);
      slabMesh.receiveShadow = true;
      root.add(slabMesh);

      // Glowing architectural edge border around each slab
      const edgeMat = trackMat(
        new THREE.LineBasicMaterial({
          color: tier.accent,
          transparent: true,
          opacity: 0.92,
        })
      );
      const edgeLine = new THREE.LineSegments(
        trackGeo(new THREE.EdgesGeometry(new THREE.BoxGeometry(slabW + 0.06, 0.22, slabD + 0.06))),
        edgeMat
      );
      edgeLine.position.set(0, tier.y - 0.08, 0);
      root.add(edgeLine);

      // Glowing tier-colored structural locking collars on all 4 corner stanchions
      const collarMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: tier.accent,
          emissive: tier.accent,
          emissiveIntensity: 0.72,
          roughness: 0.25,
          metalness: 0.5,
          transparent: true,
          opacity: 0.95,
        })
      );
      for (const [cx, cz] of cornerOffsets) {
        const collar = new THREE.Mesh(collarGeo, collarMat);
        collar.position.set(cx, tier.y - 0.05, cz);
        root.add(collar);
      }

      // Front-left flush deck identification plate (enlarged for crisp readability)
      const labelTex = trackTex(
        createTierLabelTexture(tier.code, tier.title, bucket.length, tier.accent, isDark, maxAnisotropy)
      );
      const plateMat = trackMat(
        new THREE.MeshBasicMaterial({ map: labelTex, transparent: true, opacity: 0.96 })
      );
      const labelPlate = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(6.4, 1.6)), plateMat);
      labelPlate.rotation.x = -Math.PI / 2;
      labelPlate.position.set(-slabW / 2 + 3.8, tier.y + 0.03, slabD / 2 - 1.25);
      root.add(labelPlate);

      // Large upright floating architectural elevation plaque mounted off the front-left corner
      const plaqueMat = trackMat(
        new THREE.MeshBasicMaterial({
          map: labelTex,
          transparent: true,
          opacity: 0.98,
          side: THREE.DoubleSide,
        })
      );
      const uprightPlaque = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(5.6, 1.4)), plaqueMat);
      uprightPlaque.position.set(-slabW / 2 - 3.15, tier.y + 0.75, slabD / 2 - 0.55);
      uprightPlaque.rotation.y = 0.26;
      root.add(uprightPlaque);

      // Horizontal brushed-steel cantilever strut linking upright plaque to the corner stanchion
      const strut = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.95, 0.08, 0.08)),
        sharedDeviceResources.brushedSteelMat
      );
      strut.position.set(-slabW / 2 - 0.05, tier.y + 0.72, slabD / 2 - 0.55);
      root.add(strut);

      const assembliesInTier: Device3DAssembly[] = [];

      // Seat enlarged devices & bold signs cleanly on this tier slab
      const deviceScale = 1.26;
      if (bucket.length > 0) {
        const cols = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(bucket.length * 1.35))));
        const rows = Math.ceil(bucket.length / cols);
        bucket.forEach((node, idx) => {
          const row = Math.floor(idx / cols);
          const col = idx % cols;
          const itemsInRow = row === rows - 1 ? bucket.length - row * cols : cols;
          const x = (col - (itemsInRow - 1) / 2) * spacingX;
          const z = (row - (rows - 1) / 2) * spacingZ - 0.55;
          const pos = new THREE.Vector3(x, tier.y, z);
          nodePositions.set(node.id, pos);
          nodeTierLookup.set(node.id, t);

          const assembly = buildDeviceAssembly(node, sharedDeviceResources);
          assembly.group.position.copy(pos);
          assembly.group.scale.setScalar(deviceScale);
          // Boost sign legibility further while keeping it comfortably below the next glass deck
          assembly.signMesh.scale.setScalar(1.24);
          if (assembly.signMesh.position.y * deviceScale > 5.4) {
            assembly.signMesh.position.y = 5.4 / deviceScale;
          }
          root.add(assembly.group);
          assemblies.set(node.id, assembly);
          assembliesInTier.push(assembly);
          interactiveObjects.push(assembly.group);
          if (t === 0) {
            colliders.push({
              nodeId: node.id,
              x: pos.x,
              z: pos.z,
              radius: assembly.colliderRadius * deviceScale,
            });
          }
        });
      }

      tierVisuals.push({
        slabMat,
        edgeMat,
        plateMat,
        plaqueMat,
        collarMat,
        baseSlabOpacity,
        assembliesInTier,
      });
    }

    // Inter-tier vertical fiber trunks (with illuminated deck pass-through grommets) & intra-tier arcs
    const grommetGeo = trackGeo(new THREE.TorusGeometry(0.22, 0.042, 10, 20));
    for (let i = 0; i < map.links.length; i++) {
      const link = map.links[i];
      const pA = nodePositions.get(link.source);
      const pB = nodePositions.get(link.target);
      if (!pA || !pB) continue;

      const tierA = nodeTierLookup.get(link.source) ?? 0;
      const tierB = nodeTierLookup.get(link.target) ?? 0;
      const aHeight = (assemblies.get(link.source)?.height ?? 1.6) * 1.26;
      const bHeight = (assemblies.get(link.target)?.height ?? 1.6) * 1.26;
      const sameTier = tierA === tierB;

      let curve: THREE.CatmullRomCurve3;
      const hex = LINK_HEX[link.type] || '#38bdf8';
      const baseOpacity = link.type === 'wireless' ? 0.62 : 0.94;
      const baseEmissive = sameTier ? 0.72 : 0.92;
      const conduitMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: hex,
          emissive: hex,
          emissiveIntensity: baseEmissive,
          roughness: 0.28,
          metalness: 0.2,
          transparent: true,
          opacity: baseOpacity,
        })
      );

      if (sameTier) {
        const start = new THREE.Vector3(pA.x, pA.y + Math.min(aHeight * 0.78, 2.2), pA.z);
        const end = new THREE.Vector3(pB.x, pB.y + Math.min(bHeight * 0.78, 2.2), pB.z);
        const mid = new THREE.Vector3(
          (pA.x + pB.x) / 2,
          pA.y + Math.max(aHeight, bHeight) + 1.4,
          (pA.z + pB.z) / 2
        );
        curve = new THREE.CatmullRomCurve3([start, mid, end]);
      } else {
        const low = pA.y < pB.y ? pA : pB;
        const high = pA.y < pB.y ? pB : pA;
        const lowH = pA.y < pB.y ? aHeight : bHeight;
        const start = new THREE.Vector3(low.x, low.y + Math.min(lowH * 0.85, 2.4), low.z);
        const end = new THREE.Vector3(high.x, high.y + 0.1, high.z);
        const midY = (start.y + end.y) / 2;
        const c1 = new THREE.Vector3(low.x, midY - 0.45, low.z);
        const c2 = new THREE.Vector3(high.x, midY + 0.45, high.z);
        curve = new THREE.CatmullRomCurve3(
          pA.y < pB.y ? [start, c1, c2, end] : [end, c2, c1, start]
        );

        // Illuminated pass-through grommet ring where the vertical fiber trunk meets the upper slab
        const grommet = new THREE.Mesh(grommetGeo, conduitMat);
        grommet.rotation.x = Math.PI / 2;
        grommet.position.set(high.x, high.y + 0.03, high.z);
        root.add(grommet);
      }

      const tubeGeo = trackGeo(
        new THREE.TubeGeometry(curve, 28, link.type === 'fiber' ? 0.062 : 0.048, 8, false)
      );
      root.add(new THREE.Mesh(tubeGeo, conduitMat));

      layerConduits.push({
        mat: conduitMat,
        baseOpacity,
        baseEmissive,
        tierA,
        tierB,
      });

      packetRoutes.push({
        curve,
        color: new THREE.Color(hex),
        speed: link.type === 'fiber' ? 0.44 : link.type === 'tunnel' ? 0.25 : 0.34,
        phase: (i * 0.27) % 1,
      });
    }

    // Live zero-rebuild tier spotlighting handler
    setFocusedTier = (focusedTier: number | null) => {
      tierVisuals.forEach((tv, idx) => {
        const active = focusedTier === null || focusedTier === idx;
        tv.slabMat.opacity = active ? (focusedTier === idx ? Math.min(0.95, tv.baseSlabOpacity + 0.16) : tv.baseSlabOpacity) : 0.1;
        tv.edgeMat.opacity = active ? (focusedTier === idx ? 1 : 0.92) : 0.15;
        tv.plateMat.opacity = active ? 0.96 : 0.18;
        tv.plaqueMat.opacity = active ? 0.98 : 0.22;
        tv.collarMat.opacity = active ? 0.95 : 0.2;
        tv.collarMat.emissiveIntensity = focusedTier === idx ? 1.25 : active ? 0.72 : 0.1;
        for (const a of tv.assembliesInTier) {
          a.signMesh.visible = active;
        }
      });

      for (const c of layerConduits) {
        const connected = focusedTier === null || c.tierA === focusedTier || c.tierB === focusedTier;
        c.mat.opacity = connected ? c.baseOpacity : 0.09;
        c.mat.emissiveIntensity = connected ? c.baseEmissive : 0.1;
      }
    };

    spawnPosition = new THREE.Vector3(0, 2.4, slabD / 2 + 12);
    spawnYaw = 0;
    overviewTarget = new THREE.Vector3(0, 10.6, 0);
    overviewCameraPos = new THREE.Vector3(slabW * 0.82, 22.5, Math.max(slabW, slabD) * 1.12);
  } else {
    // -------------------------------------------------------------------------
    // MODE A (DEFAULT): WALKABLE CAMPUS FLOOR — 100% ORIGINAL v2.6.3 SCENE
    // -------------------------------------------------------------------------
    nodePositions = computeWalkablePositions(map.nodes);
    let maxRadius = 16;
    let maxZ = 8;
    nodePositions.forEach((pos) => {
      const r = Math.hypot(pos.x, pos.z);
      if (r > maxRadius) maxRadius = r;
      if (pos.z > maxZ) maxZ = pos.z;
    });
    boundsRadius = Math.max(24, maxRadius + 14);

    // Extended floor plane in live walkthrough, or tightly framed deck slab for GLB export
    const floorTex = trackTex(createFloorGridTexture(isDark, maxAnisotropy));
    const floorSpan = forExport ? boundsRadius * 2.2 : 420;
    const tileRepeat = forExport ? Math.max(8, Math.round(floorSpan / 4.5)) : 90;
    floorTex.repeat.set(tileRepeat, tileRepeat);
    const floorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: isDark ? 0.72 : 0.82,
        metalness: isDark ? 0.18 : 0.06,
      })
    );
    const floorMesh = forExport
      ? new THREE.Mesh(trackGeo(new THREE.BoxGeometry(floorSpan, 0.24, floorSpan)), floorMat)
      : new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(floorSpan, floorSpan)), floorMat);
    if (forExport) {
      floorMesh.position.y = -0.12;
    } else {
      floorMesh.rotation.x = -Math.PI / 2;
    }
    floorMesh.receiveShadow = true;
    root.add(floorMesh);

    // Subtle architectural outer perimeter bollards/pillars around campus
    const pillarCount = 16;
    const pillarGeo = trackGeo(new THREE.BoxGeometry(0.45, 5.2, 0.45));
    const pillarMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? '#1e293b' : '#cbd5e1',
        roughness: 0.45,
        metalness: 0.6,
      })
    );
    const beaconCapGeo = trackGeo(new THREE.BoxGeometry(0.5, 0.14, 0.5));
    const beaconCapMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#22d3ee',
        emissive: '#06b6d4',
        emissiveIntensity: 0.85,
        roughness: 0.25,
      })
    );
    const ringR = boundsRadius + (forExport ? 0.5 : 6);
    if (forExport) {
      for (let i = 0; i < pillarCount; i++) {
        const angle = (i / pillarCount) * Math.PI * 2;
        const px = Math.cos(angle) * ringR;
        const pz = Math.sin(angle) * ringR;
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.position.set(px, 2.6, pz);
        pillar.rotation.y = -angle;
        const cap = new THREE.Mesh(beaconCapGeo, beaconCapMat);
        cap.position.set(px, 5.28, pz);
        cap.rotation.y = -angle;
        root.add(pillar, cap);
      }
    } else {
      const pillarInst = new THREE.InstancedMesh(pillarGeo, pillarMat, pillarCount);
      const beaconInst = new THREE.InstancedMesh(beaconCapGeo, beaconCapMat, pillarCount);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < pillarCount; i++) {
        const angle = (i / pillarCount) * Math.PI * 2;
        const px = Math.cos(angle) * ringR;
        const pz = Math.sin(angle) * ringR;
        dummy.position.set(px, 2.6, pz);
        dummy.rotation.set(0, -angle, 0);
        dummy.updateMatrix();
        pillarInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(px, 5.28, pz);
        dummy.updateMatrix();
        beaconInst.setMatrixAt(i, dummy.matrix);
      }
      pillarInst.instanceMatrix.needsUpdate = true;
      beaconInst.instanceMatrix.needsUpdate = true;
      root.add(pillarInst, beaconInst);
    }

    // Group nodes by subnet for walkable raised bay pads
    const subnetGroups = new Map<string, NetworkNode[]>();
    for (const node of map.nodes) {
      const key = node.subnet || 'Unassigned';
      const arr = subnetGroups.get(key) ?? [];
      arr.push(node);
      subnetGroups.set(key, arr);
    }

    let subnetIdx = 0;
    subnetGroups.forEach((groupNodes, subnetName) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZSub = -Infinity;
      for (const n of groupNodes) {
        const p = nodePositions.get(n.id);
        if (!p) continue;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZSub) maxZSub = p.z;
      }
      if (!Number.isFinite(minX)) return;

      const padW = Math.max(6.2, maxX - minX + 5.6);
      const padD = Math.max(6.2, maxZSub - minZ + 5.6);
      const padCx = (minX + maxX) / 2;
      const padCz = (minZ + maxZSub) / 2;
      const accent = SUBNET_ACCENTS[subnetIdx % SUBNET_ACCENTS.length];
      subnetIdx++;

      const padMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: isDark ? '#0f172a' : '#dbeafe',
          roughness: 0.78,
          metalness: 0.1,
          transparent: true,
          opacity: isDark ? 0.84 : 0.75,
        })
      );
      const padMesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(padW, 0.04, padD)), padMat);
      padMesh.position.set(padCx, 0.02, padCz);
      padMesh.receiveShadow = true;
      root.add(padMesh);

      // Subtle colored border frame sitting slightly above pad edge
      const edgeGeo = trackGeo(new THREE.EdgesGeometry(new THREE.BoxGeometry(padW, 0.05, padD)));
      const edgeLine = new THREE.LineSegments(
        edgeGeo,
        trackMat(new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.65 }))
      );
      edgeLine.position.set(padCx, 0.03, padCz);
      root.add(edgeLine);

      // Subnet stencil floor label on front-left corner
      const vlan = groupNodes.find((n) => n.vlan)?.vlan;
      const zoneTex = trackTex(
        createSubnetZoneTexture(subnetName, vlan, groupNodes.length, accent, isDark, maxAnisotropy)
      );
      const zoneLabel = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(4.2, 1.05)),
        trackMat(new THREE.MeshBasicMaterial({ map: zoneTex, transparent: true }))
      );
      zoneLabel.rotation.x = -Math.PI / 2;
      zoneLabel.position.set(padCx - padW / 2 + 2.35, 0.055, padCz + padD / 2 - 0.8);
      root.add(zoneLabel);
    });

    for (const node of map.nodes) {
      const pos = nodePositions.get(node.id);
      if (!pos) continue;

      const assembly = buildDeviceAssembly(node, sharedDeviceResources);
      assembly.group.position.copy(pos);

      // Orient device subtly inward toward facility center using pure Y-axis yaw (avoids Euler XYZ (π,0,π) flips for +Z nodes)
      if (pos.lengthSq() > 0.2) {
        assembly.group.rotation.set(0, Math.atan2(-pos.x, -pos.z), 0);
      }

      root.add(assembly.group);
      assemblies.set(node.id, assembly);
      interactiveObjects.push(assembly.group);
      colliders.push({
        nodeId: node.id,
        x: pos.x,
        z: pos.z,
        radius: assembly.colliderRadius,
      });
    }

    for (let i = 0; i < map.links.length; i++) {
      const link = map.links[i];
      const pA = nodePositions.get(link.source);
      const pB = nodePositions.get(link.target);
      if (!pA || !pB) continue;

      const aHeight = assemblies.get(link.source)?.height ?? 1.8;
      const bHeight = assemblies.get(link.target)?.height ?? 1.8;
      const dist = pA.distanceTo(pB);
      const archHeight = Math.max(aHeight, bHeight) + 1.4 + Math.min(3.2, dist * 0.12);

      const start = new THREE.Vector3(pA.x, Math.min(aHeight * 0.82, 1.9), pA.z);
      const mid = new THREE.Vector3((pA.x + pB.x) / 2, archHeight, (pA.z + pB.z) / 2);
      const end = new THREE.Vector3(pB.x, Math.min(bHeight * 0.82, 1.9), pB.z);

      const curve = new THREE.CatmullRomCurve3([start, mid, end]);
      const hex = LINK_HEX[link.type] || '#38bdf8';
      const tubeGeo = trackGeo(new THREE.TubeGeometry(curve, 24, link.type === 'fiber' ? 0.048 : 0.036, 8, false));
      const conduit = new THREE.Mesh(tubeGeo, getLinkMat(link.type));
      root.add(conduit);

      packetRoutes.push({
        curve,
        color: new THREE.Color(hex),
        speed: link.type === 'fiber' ? 0.42 : link.type === 'tunnel' ? 0.24 : 0.32,
        phase: (i * 0.27) % 1,
      });
    }

    // Compute safe front entrance spawn looking toward origin (0, 1.65, 0)
    const spawnZ = Math.min(boundsRadius - 4, maxZ + 8.5);
    spawnPosition = new THREE.Vector3(0, 1.72, Math.max(8, spawnZ));
    for (const c of colliders) {
      const dist = Math.hypot(spawnPosition.x - c.x, spawnPosition.z - c.z);
      if (dist < c.radius + 1.6) {
        spawnPosition.z += c.radius + 2.2;
      }
    }
    spawnYaw = 0;
    overviewTarget = new THREE.Vector3(0, 1.2, 0);
    overviewCameraPos = new THREE.Vector3(0, Math.max(18, boundsRadius * 0.72), boundsRadius * 0.95);
  }
  // Instanced packet light capsules flowing along every link curve (live view only)
  let packetMesh: THREE.InstancedMesh | null = null;
  if (!forExport && packetRoutes.length > 0) {
    const packetGeo = trackGeo(new THREE.SphereGeometry(0.11, 10, 10));
    const packetMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
      })
    );
    packetMesh = new THREE.InstancedMesh(packetGeo, packetMat, packetRoutes.length);
    for (let i = 0; i < packetRoutes.length; i++) {
      packetMesh.setColorAt(i, packetRoutes[i].color);
    }
    if (packetMesh.instanceColor) packetMesh.instanceColor.needsUpdate = true;
    root.add(packetMesh);
  }

  // Empty map architectural centerpiece so blank maps still present a cohesive walkable hall
  if (map.nodes.length === 0) {
    const ringMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: ROLE_CHIP_STYLES.cloud_gateway.accentHex,
        emissive: '#0891b2',
        emissiveIntensity: 0.5,
        roughness: 0.3,
        metalness: 0.7,
      })
    );
    const pad = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(3.2, 3.6, 0.16, 32)), sharedDeviceResources.plinthMat);
    pad.position.y = 0.08;
    const beacon = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(2.2, 0.06, 12, 48)), ringMat);
    beacon.rotation.x = Math.PI / 2;
    beacon.position.y = 0.22;
    root.add(pad, beacon);
  }

  // Pre-allocated temporaries for zero-allocation per-frame updates
  const _pt = new THREE.Vector3();
  const _mat = new THREE.Matrix4();
  const _quat = new THREE.Quaternion();
  const _scale = new THREE.Vector3(1, 1, 1);

  const updateAnimations = (elapsed: number, cameraPos: THREE.Vector3, selectedNodeId: string | null) => {
    const downFlash = 0.5 + 0.5 * Math.sin(elapsed * 6.0);

    // Billboard signs horizontally toward camera + rotate floating beacons + highlight selected/down rings & frames
    assemblies.forEach((assembly, nodeId) => {
      const signWorld = assembly.group.position;
      const dx = cameraPos.x - signWorld.x;
      const dz = cameraPos.z - signWorld.z;
      const worldAngle = Math.atan2(dx, dz);
      assembly.signMesh.rotation.y = worldAngle - assembly.group.rotation.y;

      if (assembly.beaconMesh) {
        assembly.beaconMesh.rotation.y = elapsed * 0.85;
      }

      const isSelected = nodeId === selectedNodeId;
      const ringMat = assembly.accentRing.material as THREE.MeshBasicMaterial;
      if (assembly.isDown) {
        ringMat.opacity = 0.28 + downFlash * 0.72;
        const downPulse = (isSelected ? 1.18 : 1.06) + downFlash * 0.22;
        assembly.accentRing.scale.setScalar(downPulse);
        assembly.statusMat.emissiveIntensity = 0.35 + downFlash * 2.25;
        for (let i = 0; i < assembly.downAlertMats.length; i++) {
          assembly.downAlertMats[i].opacity = 0.16 + downFlash * 0.84;
        }
      } else {
        ringMat.opacity = isSelected ? 0.95 : 0.45;
        const pulse = isSelected ? 1.18 + Math.sin(elapsed * 4) * 0.08 : 1;
        assembly.accentRing.scale.setScalar(pulse);
      }
    });

    // Flow packet pulses along links
    if (packetMesh) {
      for (let i = 0; i < packetRoutes.length; i++) {
        const route = packetRoutes[i];
        const t = (elapsed * route.speed + route.phase) % 1;
        route.curve.getPointAt(t, _pt);
        _mat.compose(_pt, _quat, _scale);
        packetMesh.setMatrixAt(i, _mat);
      }
      packetMesh.instanceMatrix.needsUpdate = true;
    }
  };

  return {
    root,
    assemblies,
    interactiveObjects,
    colliders,
    nodePositions,
    spawnPosition,
    spawnYaw,
    overviewTarget,
    overviewCameraPos,
    boundsRadius,
    layerTiers,
    setFocusedTier,
    packetMesh,
    packetRoutes,
    updateAnimations,
    dispose: () => {
      assemblies.forEach((a) => a.dispose());
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
      texs.forEach((t) => t.dispose());
    },
  };
}
