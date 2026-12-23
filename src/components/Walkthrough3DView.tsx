import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  AlertTriangle,
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  Footprints,
  Layers,
  LayoutGrid,
  Orbit,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import type { NetworkNode, TopologyMap } from '../types/network';
import { DeviceIcon, ROLE_LABELS, STATUS_META } from './DeviceIcon';
import { MapSelectorDropdown } from './MapSelectorDropdown';
import {
  buildTopologyWorld,
  type BuiltTopologyWorld,
  type LayerTierMeta,
  type ThreeSceneMode,
} from '../three/buildTopologyWorld';

interface Walkthrough3DViewProps {
  map: TopologyMap;
  maps: TopologyMap[];
  selectedNodeId: string | null;
  inspectorOpen: boolean;
  isDark: boolean;
  sceneMode?: ThreeSceneMode;
  onChangeSceneMode?: (mode: ThreeSceneMode) => void;
  onSelectMap: (mapId: string) => void;
  onDeleteMap: (mapId: string) => void;
  onSelectNode: (nodeId: string | null) => void;
  onToggleInspector: (open?: boolean) => void;
  kioskMode?: boolean;
}

type CameraMode = 'walk' | 'overview';

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl =
      probeCanvas.getContext('webgl2') ||
      probeCanvas.getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(raw);
  } catch {
    return false;
  }
}

export function Walkthrough3DView({
  map,
  maps,
  selectedNodeId,
  inspectorOpen,
  isDark,
  sceneMode: controlledSceneMode,
  onChangeSceneMode,
  onSelectMap,
  onDeleteMap,
  onSelectNode,
  onToggleInspector,
  kioskMode = false,
}: Walkthrough3DViewProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [internalSceneMode, setInternalSceneMode] = useState<ThreeSceneMode>(controlledSceneMode ?? 'floor');
  const sceneMode: ThreeSceneMode = controlledSceneMode ?? internalSceneMode;
  const [cameraMode, setCameraMode] = useState<CameraMode>(() =>
    (controlledSceneMode ?? 'floor') === 'layers' ? 'overview' : 'walk'
  );
  const [focusedTier, setFocusedTier] = useState<number | null>(null);
  const [layerTiers, setLayerTiers] = useState<LayerTierMeta[]>([]);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [showcaseActive, setShowcaseActive] = useState(false);
  const [pointerLocked, setPointerLocked] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const sceneModeRef = useRef<ThreeSceneMode>(sceneMode);
  sceneModeRef.current = sceneMode;

  const cameraModeRef = useRef<CameraMode>(cameraMode);
  cameraModeRef.current = cameraMode;

  const showcaseActiveRef = useRef(false);
  showcaseActiveRef.current = showcaseActive;

  const holdAutoRotateRef = useRef(false);

  const snapshotFnRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (kioskMode && sceneMode === 'layers') {
      setCameraMode('overview');
      setShowcaseActive(true);
    } else if (!kioskMode) {
      setShowcaseActive(false);
    }
  }, [kioskMode, sceneMode]);

  // Sync camera mode smoothly when controlled sceneMode switches from the TopBar dropdown
  const prevSceneModePropRef = useRef<ThreeSceneMode>(sceneMode);
  useEffect(() => {
    if (prevSceneModePropRef.current !== sceneMode) {
      prevSceneModePropRef.current = sceneMode;
      setFocusedTier(null);
      setShowcaseActive(false);
      orbitGlideRef.current.active = false;
      setCameraMode(sceneMode === 'layers' ? 'overview' : 'walk');
    }
  }, [sceneMode]);

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;

  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  const mapRef = useRef<TopologyMap>(map);
  mapRef.current = map;

  // Only rebuild the entire WebGL scene when structural topology, presentation mode, or theme changes
  // (prevents full context tear-down on 15s monitoring polls or status updates).
  const sceneSignature = useMemo(() => {
    const nodeSig = map.nodes
      .map((n) => `${n.id}:${n.role}:${Math.round(n.x)}:${Math.round(n.y)}:${n.subnet}:${n.hostname}:${n.ip}:${n.status}`)
      .join('|');
    const linkSig = map.links
      .map((l) => `${l.id}:${l.source}>${l.target}:${l.type}`)
      .join('|');
    return `${map.id}::${sceneMode}::${isDark ? 'd' : 'l'}::${nodeSig}::${linkSig}`;
  }, [map.id, map.nodes, map.links, sceneMode, isDark]);

  // Imperative bridge refs for teleporting/resetting from React controls
  const worldRef = useRef<BuiltTopologyWorld | null>(null);
  const orbitControlRef = useRef<{ orbit: OrbitControls; camera: THREE.PerspectiveCamera } | null>(null);
  const orbitGlideRef = useRef<{
    target: THREE.Vector3;
    camPos: THREE.Vector3;
    active: boolean;
  }>({
    target: new THREE.Vector3(),
    camPos: new THREE.Vector3(),
    active: false,
  });
  const lastSceneKeyRef = useRef<string | null>(null);
  const teleportTargetRef = useRef<{
    pos: THREE.Vector3;
    yaw: number;
    pitch: number;
    active: boolean;
  }>({
    pos: new THREE.Vector3(),
    yaw: 0,
    pitch: -0.06,
    active: false,
  });

  const walkStateRef = useRef({
    pos: new THREE.Vector3(0, 1.72, 16),
    velX: 0,
    velZ: 0,
    velY: 0,
    grounded: true,
    yaw: 0,
    pitch: -0.05,
    bobPhase: 0,
  });

  const selectedNode: NetworkNode | null = useMemo(
    () => map.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [map.nodes, selectedNodeId]
  );

  const downNodes = useMemo(
    () => map.nodes.filter((n) => n.status === 'down'),
    [map.nodes]
  );
  const downFocusCursorRef = useRef(0);

  const focusNextDownHost = () => {
    if (downNodes.length === 0) return;
    const idx = downFocusCursorRef.current % downNodes.length;
    downFocusCursorRef.current = (idx + 1) % downNodes.length;
    focusHost(downNodes[idx].id);
  };

  const handleChangeSceneMode = (nextMode: ThreeSceneMode) => {
    if (onChangeSceneMode) {
      onChangeSceneMode(nextMode);
    } else {
      setInternalSceneMode(nextMode);
    }
    setFocusedTier(null);
    setShowcaseActive(false);
    orbitGlideRef.current.active = false;
    setCameraMode(nextMode === 'layers' ? 'overview' : 'walk');
  };

  const handleToggleShowcase = () => {
    setShowcaseActive((prev) => {
      const next = !prev;
      if (next) {
        if (cameraModeRef.current !== 'overview') {
          setCameraMode('overview');
        }
        const world = worldRef.current;
        if (world) {
          setFocusedTier(null);
          world.setFocusedTier(null);
          orbitGlideRef.current.target.copy(world.overviewTarget);
          orbitGlideRef.current.camPos.copy(world.overviewCameraPos);
          orbitGlideRef.current.active = true;
        }
      }
      return next;
    });
  };

  const handleSnapshotPng = () => {
    snapshotFnRef.current?.();
  };

  // Automatic tier spotlight cycle while Showcase Tour is active in 3D Layer Stack.
  // In Kiosk / Wallboard mode, each tier performs a brief close-up glide onto its
  // upright elevation label plaque before pulling back to reveal the full tier.
  useEffect(() => {
    if (!showcaseActive || sceneMode !== 'layers' || layerTiers.length === 0) {
      holdAutoRotateRef.current = false;
      return;
    }

    const sequence: Array<number | null> = [null, ...[...layerTiers].reverse().map((t) => t.index)];
    let step = 0;
    let timerId: number | null = null;
    let cancelled = false;

    const schedule = (delayMs: number, fn: () => void) => {
      timerId = window.setTimeout(() => {
        if (!cancelled) fn();
      }, delayMs);
    };

    const runStep = () => {
      if (!showcaseActiveRef.current || cameraModeRef.current !== 'overview') {
        schedule(1000, runStep);
        return;
      }

      step = (step + 1) % sequence.length;
      const tierIdx = sequence[step];
      const world = worldRef.current;
      if (!world) {
        schedule(1000, runStep);
        return;
      }

      setFocusedTier(tierIdx);
      world.setFocusedTier(tierIdx);

      if (tierIdx === null) {
        holdAutoRotateRef.current = false;
        orbitGlideRef.current.target.copy(world.overviewTarget);
        orbitGlideRef.current.camPos.copy(world.overviewCameraPos);
        orbitGlideRef.current.active = true;
        schedule(kioskMode ? 3200 : 4500, runStep);
        return;
      }

      const tier = world.layerTiers.find((t) => t.index === tierIdx);
      if (!tier) {
        schedule(1000, runStep);
        return;
      }

      const glideToFullTier = () => {
        holdAutoRotateRef.current = false;
        orbitGlideRef.current.target.set(0, tier.y + 1.4, 0);
        orbitGlideRef.current.camPos.set(
          tier.slabW * 0.56,
          tier.y + 7.4,
          Math.max(tier.slabW, tier.slabD) * 0.78
        );
        orbitGlideRef.current.active = true;
      };

      if (kioskMode) {
        // Phase 1: Momentarily zoom squarely onto the upright layer elevation label plaque
        const plaqueAngle = 0.26;
        const px = -tier.slabW / 2 - 3.15;
        const py = tier.y + 0.75;
        const pz = tier.slabD / 2 - 0.55;
        const closeDist = 5.4;

        holdAutoRotateRef.current = true;
        orbitGlideRef.current.target.set(px, py, pz);
        orbitGlideRef.current.camPos.set(
          px + Math.sin(plaqueAngle) * closeDist,
          py + 0.35,
          pz + Math.cos(plaqueAngle) * closeDist
        );
        orbitGlideRef.current.active = true;

        // Phase 2: Pull back smoothly to show the full tier with gentle turntable orbit
        schedule(1850, () => {
          if (!showcaseActiveRef.current || cameraModeRef.current !== 'overview') return;
          glideToFullTier();
          schedule(3600, runStep);
        });
      } else {
        glideToFullTier();
        schedule(4500, runStep);
      }
    };

    // Start promptly in Kiosk mode after a brief full-stack establishing beat
    schedule(kioskMode ? 1600 : 4500, runStep);

    return () => {
      cancelled = true;
      holdAutoRotateRef.current = false;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [showcaseActive, sceneMode, layerTiers, kioskMode]);

  const handleFocusTier = (tierIndex: number | null) => {
    setShowcaseActive(false);
    const world = worldRef.current;
    setFocusedTier(tierIndex);
    if (!world) return;
    world.setFocusedTier(tierIndex);

    if (cameraModeRef.current === 'walk') {
      if (tierIndex === null) {
        teleportTargetRef.current = {
          pos: world.spawnPosition.clone(),
          yaw: world.spawnYaw,
          pitch: -0.05,
          active: true,
        };
        return;
      }
      const tier = world.layerTiers.find((t) => t.index === tierIndex);
      if (!tier) return;
      teleportTargetRef.current = {
        pos: new THREE.Vector3(0, tier.y + 2.4, tier.slabD / 2 + 10),
        yaw: 0,
        pitch: -0.06,
        active: true,
      };
      return;
    }

    if (tierIndex === null) {
      orbitGlideRef.current.target.copy(world.overviewTarget);
      orbitGlideRef.current.camPos.copy(world.overviewCameraPos);
      orbitGlideRef.current.active = true;
      return;
    }

    const tier = world.layerTiers.find((t) => t.index === tierIndex);
    if (!tier) return;
    orbitGlideRef.current.target.set(0, tier.y + 1.4, 0);
    orbitGlideRef.current.camPos.set(
      tier.slabW * 0.56,
      tier.y + 7.4,
      Math.max(tier.slabW, tier.slabD) * 0.78
    );
    orbitGlideRef.current.active = true;
  };

  // Trigger smooth focus/teleport in front of a chosen host
  const focusHost = (nodeId: string) => {
    const world = worldRef.current;
    if (!world) return;
    const nodePos = world.nodePositions.get(nodeId);
    if (!nodePos) return;

    onSelectNode(nodeId);

    // For Layer Stack hosts, spotlight the tier and glide whichever camera mode is active
    if (sceneModeRef.current === 'layers') {
      const matchingTier = world.layerTiers.find((t) => Math.abs(t.y - nodePos.y) < 0.6);
      if (matchingTier) {
        setFocusedTier(matchingTier.index);
        world.setFocusedTier(matchingTier.index);
      }
      if (cameraModeRef.current === 'walk') {
        const radial = new THREE.Vector3(nodePos.x, 0, nodePos.z);
        if (radial.lengthSq() < 0.1) {
          radial.set(0, 0, 1);
        } else {
          radial.normalize();
        }
        const standPos = new THREE.Vector3(
          nodePos.x + radial.x * 5.2,
          nodePos.y + 2.1,
          nodePos.z + radial.z * 5.2
        );
        const lookDx = nodePos.x - standPos.x;
        const lookDz = nodePos.z - standPos.z;
        teleportTargetRef.current = {
          pos: standPos,
          yaw: Math.atan2(-lookDx, -lookDz),
          pitch: -0.1,
          active: true,
        };
        return;
      }
      orbitGlideRef.current.target.set(nodePos.x, nodePos.y + 1.4, nodePos.z);
      orbitGlideRef.current.camPos.set(nodePos.x + 7.5, nodePos.y + 4.8, nodePos.z + 8.5);
      orbitGlideRef.current.active = true;
      return;
    }

    // Stand 4.4m radially outward from host looking back toward it
    const radial = new THREE.Vector3(nodePos.x, 0, nodePos.z);
    if (radial.lengthSq() < 0.1) {
      radial.set(0, 0, 1);
    } else {
      radial.normalize();
    }
    const standPos = new THREE.Vector3(
      nodePos.x + radial.x * 4.4,
      1.72,
      nodePos.z + radial.z * 4.4
    );

    const lookDx = nodePos.x - standPos.x;
    const lookDz = nodePos.z - standPos.z;
    const targetYaw = Math.atan2(-lookDx, -lookDz);

    teleportTargetRef.current = {
      pos: standPos,
      yaw: targetYaw,
      pitch: -0.04,
      active: true,
    };

    if (cameraModeRef.current !== 'walk') {
      setCameraMode('walk');
    }
  };

  const resetSpawn = () => {
    const world = worldRef.current;
    if (!world) return;
    if (sceneModeRef.current === 'layers') {
      setFocusedTier(null);
      world.setFocusedTier(null);
    }
    if (cameraModeRef.current === 'overview') {
      orbitGlideRef.current.target.copy(world.overviewTarget);
      orbitGlideRef.current.camPos.copy(world.overviewCameraPos);
      orbitGlideRef.current.active = true;
      return;
    }
    teleportTargetRef.current = {
      pos: world.spawnPosition.clone(),
      yaw: world.spawnYaw,
      pitch: -0.05,
      active: true,
    };
  };

  // Toggle dock via 'H' key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Main Three.js scene & walkthrough controller lifecycle
  useEffect(() => {
    const mountEl = mountRef.current;
    if (!mountEl) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    const width = Math.max(1, mountEl.clientWidth);
    const height = Math.max(1, mountEl.clientHeight);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = isDark ? 1.08 : 1.0;
    renderer.shadowMap.enabled = !isSoftwareGl;
    if (!isSoftwareGl) {
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    mountEl.innerHTML = '';
    mountEl.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const scene = new THREE.Scene();
    const skyBgHex = isDark ? '#070b14' : '#dbe6f2';
    scene.background = new THREE.Color(skyBgHex);
    scene.fog = new THREE.FogExp2(skyBgHex, 0.0115);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;
    roomEnv.dispose();
    pmrem.dispose();

    // Grounded 3-point warm/cool lighting
    const hemiLight = new THREE.HemisphereLight(
      isDark ? '#8ab4f8' : '#e0f2fe',
      isDark ? '#0f172a' : '#64748b',
      isDark ? 0.85 : 1.05
    );
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#fff5e6', isDark ? 2.1 : 2.35);
    keyLight.position.set(22, 32, 18);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 90;
      keyLight.shadow.camera.left = -36;
      keyLight.shadow.camera.right = 36;
      keyLight.shadow.camera.top = 36;
      keyLight.shadow.camera.bottom = -36;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#38bdf8', isDark ? 0.9 : 0.65);
    rimLight.position.set(-24, 16, -20);
    scene.add(rimLight);

    const camera = new THREE.PerspectiveCamera(62, width / height, 0.12, 420);
    camera.rotation.order = 'YXZ';

    const currentMap = mapRef.current;
    const activeSceneMode = sceneModeRef.current;
    const world = buildTopologyWorld(currentMap, isDark, renderer.capabilities.getMaxAnisotropy(), {
      sceneMode: activeSceneMode,
    });
    worldRef.current = world;
    setLayerTiers(world.layerTiers);
    scene.add(world.root);

    // Adapt camera clip plane and atmospheric fog for larger 100-node stacks
    camera.far = Math.max(320, world.boundsRadius * 6.5);
    camera.updateProjectionMatrix();
    scene.fog = new THREE.FogExp2(skyBgHex, Math.min(0.0115, 0.42 / Math.max(36, world.boundsRadius)));

    // Only reset player spawn when switching map or 3D presentation mode; preserve position during live host edits/probes
    const walkState = walkStateRef.current;
    const sceneKey = `${currentMap.id}::${activeSceneMode}`;
    if (lastSceneKeyRef.current !== sceneKey) {
      lastSceneKeyRef.current = sceneKey;
      walkState.pos.copy(world.spawnPosition);
      walkState.velX = 0;
      walkState.velZ = 0;
      walkState.velY = 0;
      walkState.grounded = true;
      walkState.yaw = world.spawnYaw;
      walkState.pitch = -0.05;
      walkState.bobPhase = 0;
      teleportTargetRef.current.active = false;
      orbitGlideRef.current.active = false;
      setFocusedTier(null);
    }

    camera.position.copy(walkState.pos);
    camera.rotation.set(walkState.pitch, walkState.yaw, 0, 'YXZ');

    // OrbitControls for Overview Flyover toggle
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.07;
    orbit.autoRotate = false;
    orbit.autoRotateSpeed = 1.15;
    orbit.maxPolarAngle = activeSceneMode === 'layers' ? Math.PI * 0.58 : Math.PI / 2 - 0.04;
    orbit.minDistance = 4;
    orbit.maxDistance = Math.max(65, world.boundsRadius * 2.4);
    orbit.target.copy(world.overviewTarget);
    orbit.enabled = cameraModeRef.current === 'overview';
    const onOrbitStart = () => {
      orbitGlideRef.current.active = false;
      if (showcaseActiveRef.current) {
        setShowcaseActive(false);
      }
    };
    orbit.addEventListener('start', onOrbitStart);
    orbitControlRef.current = { orbit, camera };
    if (orbit.enabled) {
      camera.position.copy(world.overviewCameraPos);
      orbit.update();
    }

    snapshotFnRef.current = () => {
      renderer.render(scene, camera);
      const dataUrl = renderer.domElement.toDataURL('image/png');
      const slug =
        (mapRef.current.name || 'fyxor-netmap')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || 'fyxor-netmap';
      const suffix = sceneModeRef.current === 'layers' ? 'layer-stack-3d' : 'campus-3d';
      const link = document.createElement('a');
      link.download = `${slug}-${suffix}.png`;
      link.href = dataUrl;
      link.click();
    };

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Input handling (WASD + Arrows + Q/E yaw + Shift sprint + Space jump + PointerLock/Click-Drag fallback)
    const keys = new Set<string>();
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    let pointerDownOnCanvas = false;
    let isDraggingLook = false;
    let dragDistance = 0;
    let lastPointerX = 0;
    let lastPointerY = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (
        e.code === 'Space' ||
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight'
      ) {
        e.preventDefault();
      }
      keys.add(e.code);
      if (
        e.code === 'Space' &&
        cameraModeRef.current === 'walk' &&
        activeSceneMode !== 'layers' &&
        walkState.grounded
      ) {
        walkState.velY = 5.4;
        walkState.grounded = false;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keys.delete(e.code);
    };

    const onWindowBlur = () => {
      keys.clear();
      pointerDownOnCanvas = false;
      isDraggingLook = false;
    };

    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === renderer.domElement;
      setPointerLocked(locked);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownOnCanvas = true;
      isDraggingLook = true;
      dragDistance = 0;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (cameraModeRef.current !== 'walk') return;

      if (document.pointerLockElement === renderer.domElement) {
        teleportTargetRef.current.active = false;
        walkState.yaw -= e.movementX * 0.0022;
        walkState.pitch = THREE.MathUtils.clamp(
          walkState.pitch - e.movementY * 0.0022,
          -Math.PI / 2.3,
          Math.PI / 2.3
        );
        return;
      }

      if (isDraggingLook) {
        const dx = e.clientX - lastPointerX;
        const dy = e.clientY - lastPointerY;
        dragDistance += Math.abs(dx) + Math.abs(dy);
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;

        if (dragDistance > 3) {
          teleportTargetRef.current.active = false;
          walkState.yaw -= dx * 0.0036;
          walkState.pitch = THREE.MathUtils.clamp(
            walkState.pitch - dy * 0.0036,
            -Math.PI / 2.3,
            Math.PI / 2.3
          );
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!pointerDownOnCanvas) return;
      pointerDownOnCanvas = false;
      const wasShortClick = dragDistance <= 6;
      isDraggingLook = false;

      if (!wasShortClick || e.button !== 0) return;

      // Short click: check raycast first; if hitting a node select it, else try PointerLock in Walk mode
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(world.interactiveObjects, true);
      if (hits.length > 0) {
        let obj: THREE.Object3D | null = hits[0].object;
        while (obj && !obj.userData.nodeId) {
          obj = obj.parent;
        }
        if (obj?.userData.nodeId) {
          if (document.pointerLockElement === renderer.domElement) {
            document.exitPointerLock?.();
          }
          onSelectNodeRef.current(String(obj.userData.nodeId));
          return;
        }
      }

      if (cameraModeRef.current === 'walk' && document.pointerLockElement !== renderer.domElement) {
        try {
          const maybePromise = renderer.domElement.requestPointerLock?.() as unknown;
          if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
            (maybePromise as Promise<void>).catch(() => {
              // Iframe may block pointer lock; drag-look and Q/E remain active seamlessly
            });
          }
        } catch {
          // Graceful iframe fallback
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    const resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 2 || rect.height < 2) return;
      camera.aspect = rect.width / rect.height;
      camera.updateProjectionMatrix();
      renderer.setSize(rect.width, rect.height);
    });
    resizeObserver.observe(mountEl);

    // Pre-allocated movement vectors outside animation loop
    const _forward = new THREE.Vector3();
    const _right = new THREE.Vector3();
    const _moveDir = new THREE.Vector3();
    const _upAxis = new THREE.Vector3(0, 1, 0);
    const _orbitOffset = new THREE.Vector3();
    const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
    const maxTierY = world.layerTiers.reduce((acc, t) => Math.max(acc, t.y), 22);
    const maxFlyY = Math.max(32, maxTierY + 14);
    const clock = new THREE.Clock();

    let prevMode: CameraMode = cameraModeRef.current;
    let rafId = 0;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const scheduleNext = (tickFn: () => void) => {
      if (disposed || document.hidden) return;
      if (isSoftwareGl) {
        const gl = renderer.getContext();
        gl.finish();
        timeoutId = setTimeout(() => {
          if (!disposed && !document.hidden) rafId = requestAnimationFrame(tickFn);
        }, 16);
      } else {
        rafId = requestAnimationFrame(tickFn);
      }
    };

    const tick = () => {
      if (disposed || document.hidden) return;
      const dt = Math.min(0.05, clock.getDelta());
      const elapsed = clock.elapsedTime;
      const mode = cameraModeRef.current;

      // Sync mode transitions smoothly
      if (mode !== prevMode) {
        if (mode === 'overview') {
          if (document.pointerLockElement === renderer.domElement) {
            document.exitPointerLock?.();
          }
          orbit.enabled = true;
          orbit.target.copy(world.overviewTarget);
          camera.position.copy(world.overviewCameraPos);
          orbit.update();
        } else {
          orbit.enabled = false;
          if (activeSceneMode === 'layers') {
            // Preserve current Layer Stack vantage point when switching from Flyover into Walk
            _euler.setFromQuaternion(camera.quaternion, 'YXZ');
            walkState.pos.copy(camera.position);
            walkState.pos.y = THREE.MathUtils.clamp(walkState.pos.y, 1.2, maxFlyY);
            walkState.yaw = _euler.y;
            walkState.pitch = THREE.MathUtils.clamp(_euler.x, -Math.PI / 2.3, Math.PI / 2.3);
            walkState.velX = 0;
            walkState.velY = 0;
            walkState.velZ = 0;
            walkState.grounded = true;
            teleportTargetRef.current.active = false;
          }
          camera.position.copy(walkState.pos);
          camera.rotation.set(walkState.pitch, walkState.yaw, 0, 'YXZ');
        }
        prevMode = mode;
      }

      if (mode === 'walk') {
        const isLayerFreeWalk = activeSceneMode === 'layers';
        const tp = teleportTargetRef.current;
        if (tp.active) {
          walkState.pos.x = THREE.MathUtils.damp(walkState.pos.x, tp.pos.x, 7.5, dt);
          walkState.pos.y = THREE.MathUtils.damp(walkState.pos.y, tp.pos.y, 7.5, dt);
          walkState.pos.z = THREE.MathUtils.damp(walkState.pos.z, tp.pos.z, 7.5, dt);

          // Shortest angular interpolation for yaw
          let yawDiff = ((tp.yaw - walkState.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
          if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
          walkState.yaw += yawDiff * Math.min(1, dt * 7.5);
          walkState.pitch = THREE.MathUtils.damp(walkState.pitch, tp.pitch, 7.5, dt);

          if (walkState.pos.distanceTo(tp.pos) < 0.08 && Math.abs(yawDiff) < 0.03) {
            tp.active = false;
          }
        }

        const isSprint = keys.has('ShiftLeft') || keys.has('ShiftRight');

        // Keyboard yaw turning (Q/E)
        const turnSpeed = isLayerFreeWalk ? (isSprint ? 2.4 : 1.7) : 1.9;
        if (keys.has('KeyQ')) {
          tp.active = false;
          walkState.yaw += turnSpeed * dt;
        }
        if (keys.has('KeyE')) {
          tp.active = false;
          walkState.yaw -= turnSpeed * dt;
        }

        // Horizontal movement axes relative to yaw
        _forward.set(-Math.sin(walkState.yaw), 0, -Math.cos(walkState.yaw));
        _right.set(Math.cos(walkState.yaw), 0, -Math.sin(walkState.yaw));

        let fwdInput = 0;
        let strafeInput = 0;
        let vertInput = 0;
        if (keys.has('KeyW') || keys.has('ArrowUp')) fwdInput += 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) fwdInput -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) strafeInput += 1;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) strafeInput -= 1;
        if (isLayerFreeWalk) {
          if (keys.has('KeyR') || keys.has('Space')) vertInput += 1;
          if (keys.has('KeyF') || keys.has('KeyC')) vertInput -= 1;
        }

        if (fwdInput !== 0 || strafeInput !== 0 || vertInput !== 0) {
          tp.active = false;
        }

        _moveDir.set(0, 0, 0);
        _moveDir.addScaledVector(_forward, fwdInput);
        _moveDir.addScaledVector(_right, strafeInput);
        if (_moveDir.lengthSq() > 0) _moveDir.normalize();

        const targetSpeed = isLayerFreeWalk ? (isSprint ? 28 : 15) : isSprint ? 13.5 : 7.6;

        walkState.velX = THREE.MathUtils.damp(walkState.velX, _moveDir.x * targetSpeed, 11, dt);
        walkState.velZ = THREE.MathUtils.damp(walkState.velZ, _moveDir.z * targetSpeed, 11, dt);

        walkState.pos.x += walkState.velX * dt;
        walkState.pos.z += walkState.velZ * dt;

        if (isLayerFreeWalk) {
          // Full Flyover-parity vertical elevation controls (R/Space up, F/C down) across all tiers
          const targetVertSpeed = isSprint ? 20 : 11;
          walkState.velY = THREE.MathUtils.damp(walkState.velY, vertInput * targetVertSpeed, 11, dt);
          walkState.pos.y = THREE.MathUtils.clamp(walkState.pos.y + walkState.velY * dt, 1.2, maxFlyY);
          walkState.grounded = true;
        } else {
          // Vertical jump / ground gravity on Campus Walk floor
          if (!walkState.grounded) {
            walkState.velY -= 15.5 * dt;
            walkState.pos.y += walkState.velY * dt;
            if (walkState.pos.y <= 1.72) {
              walkState.pos.y = 1.72;
              walkState.velY = 0;
              walkState.grounded = true;
            }
          }

          // Circle-vs-circle collider push-out so player slides cleanly around equipment pedestals
          const playerRadius = 0.65;
          for (const col of world.colliders) {
            const dx = walkState.pos.x - col.x;
            const dz = walkState.pos.z - col.z;
            const minSep = col.radius + playerRadius;
            const d2 = dx * dx + dz * dz;
            if (d2 < minSep * minSep) {
              const d = Math.max(0.001, Math.sqrt(d2));
              const push = minSep - d;
              walkState.pos.x += (dx / d) * push;
              walkState.pos.z += (dz / d) * push;
            }
          }
        }

        // Clamp within architectural bounds
        const rFromCenter = Math.hypot(walkState.pos.x, walkState.pos.z);
        const maxWalkR = isLayerFreeWalk ? Math.max(world.boundsRadius + 24, 52) : world.boundsRadius + 3.5;
        if (rFromCenter > maxWalkR) {
          const ratio = maxWalkR / rFromCenter;
          walkState.pos.x *= ratio;
          walkState.pos.z *= ratio;
        }

        const speedMag = Math.hypot(walkState.velX, walkState.velZ);
        let bobOffset = 0;
        if (!isLayerFreeWalk && !reducedMotion && walkState.grounded && speedMag > 0.4) {
          walkState.bobPhase += dt * (isSprint ? 11 : 7.5);
          bobOffset = Math.sin(walkState.bobPhase) * 0.032 * Math.min(1, speedMag / 7);
        }

        camera.position.set(walkState.pos.x, walkState.pos.y + bobOffset, walkState.pos.z);
        camera.rotation.set(walkState.pitch, walkState.yaw, 0, 'YXZ');
      } else {
        // WASD / Arrow keys + R/F (elevation) + Q/E (orbit around target) navigation in Flyover mode
        let flyFwd = 0;
        let flyStrafe = 0;
        let flyVert = 0;
        let flyOrbitYaw = 0;
        if (keys.has('KeyW') || keys.has('ArrowUp')) flyFwd += 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) flyFwd -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) flyStrafe += 1;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) flyStrafe -= 1;
        if (keys.has('KeyR') || keys.has('Space')) flyVert += 1;
        if (keys.has('KeyF') || keys.has('KeyC')) flyVert -= 1;
        if (keys.has('KeyQ')) flyOrbitYaw += 1;
        if (keys.has('KeyE')) flyOrbitYaw -= 1;

        const glide = orbitGlideRef.current;
        if (flyFwd !== 0 || flyStrafe !== 0 || flyVert !== 0 || flyOrbitYaw !== 0) {
          glide.active = false;
          if (showcaseActiveRef.current) {
            setShowcaseActive(false);
          }
          const isFast = keys.has('ShiftLeft') || keys.has('ShiftRight');
          const flySpeed = isFast ? 28 : 15;

          // Compute camera-relative horizontal forward & right axes
          camera.getWorldDirection(_forward);
          _forward.y = 0;
          if (_forward.lengthSq() > 0.0001) {
            _forward.normalize();
          } else {
            _forward.set(0, 0, -1);
          }
          _right.crossVectors(_forward, _upAxis).normalize();

          _moveDir.set(0, 0, 0);
          _moveDir.addScaledVector(_forward, flyFwd);
          _moveDir.addScaledVector(_right, flyStrafe);
          if (_moveDir.lengthSq() > 0) _moveDir.normalize();

          const dx = _moveDir.x * flySpeed * dt;
          const dz = _moveDir.z * flySpeed * dt;
          const dy = flyVert * (isFast ? 20 : 11) * dt;

          camera.position.x += dx;
          camera.position.z += dz;
          orbit.target.x += dx;
          orbit.target.z += dz;

          const nextTargetY = THREE.MathUtils.clamp(orbit.target.y + dy, 0.5, maxFlyY);
          const appliedDy = nextTargetY - orbit.target.y;
          orbit.target.y = nextTargetY;
          camera.position.y = Math.max(1.2, camera.position.y + appliedDy);

          if (flyOrbitYaw !== 0) {
            const angle = flyOrbitYaw * (isFast ? 1.8 : 1.1) * dt;
            _orbitOffset.subVectors(camera.position, orbit.target);
            _orbitOffset.applyAxisAngle(_upAxis, angle);
            camera.position.copy(orbit.target).add(_orbitOffset);
          }
        } else if (glide.active) {
          orbit.target.x = THREE.MathUtils.damp(orbit.target.x, glide.target.x, 6.5, dt);
          orbit.target.y = THREE.MathUtils.damp(orbit.target.y, glide.target.y, 6.5, dt);
          orbit.target.z = THREE.MathUtils.damp(orbit.target.z, glide.target.z, 6.5, dt);
          camera.position.x = THREE.MathUtils.damp(camera.position.x, glide.camPos.x, 6.5, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, glide.camPos.y, 6.5, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, glide.camPos.z, 6.5, dt);
          if (
            orbit.target.distanceTo(glide.target) < 0.08 &&
            camera.position.distanceTo(glide.camPos) < 0.14
          ) {
            glide.active = false;
          }
        }
        orbit.autoRotate = showcaseActiveRef.current && !glide.active && !holdAutoRotateRef.current;
        orbit.update();
      }

      world.updateAnimations(elapsed, camera.position, selectedNodeIdRef.current);
      renderer.render(scene, camera);

      scheduleNext(tick);
    };

    const onVisibilityChange = () => {
      if (disposed) return;
      if (document.hidden) {
        cancelAnimationFrame(rafId);
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
      } else {
        clock.getDelta(); // reset dt spike after tab resume
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (!document.hidden) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (timeoutId) clearTimeout(timeoutId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resizeObserver.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      if (document.pointerLockElement === renderer.domElement) {
        document.exitPointerLock?.();
      }

      orbit.removeEventListener('start', onOrbitStart);
      orbitControlRef.current = null;
      snapshotFnRef.current = null;
      orbit.dispose();
      world.dispose();
      worldRef.current = null;
      envRT.dispose();
      renderer.dispose();
      mountEl.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneSignature, isDark]);

  if (webglUnavailable) {
    return (
      <div className="flex-1 flex items-center justify-center bg-slate-100 dark:bg-neutral-950 p-8">
        <div className="max-w-md rounded-xl border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 text-center space-y-2">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            WebGL 3D Viewport Unavailable
          </h2>
          <p className="text-xs text-slate-600 dark:text-zinc-400">
            This browser environment does not expose a WebGL rendering context. Switch to the Topology view to inspect your network map in 2D.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 relative min-h-0 overflow-hidden bg-slate-950">
      {/* Isolated WebGL Viewport Container */}
      <div ref={mountRef} className="w-full h-full relative select-none cursor-grab active:cursor-grabbing" />

      {/* Center Reticle in Walk Mode when Pointer Locked */}
      {cameraMode === 'walk' && pointerLocked && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
          <Crosshair className="w-5 h-5 text-cyan-400/80" />
        </div>
      )}

      {/* Context Lost Notice */}
      {contextLost && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/90 text-white text-sm">
          Restoring 3D graphics context...
        </div>
      )}

      {/* Minimal Top-Left Scene Badge (opaque backing, no backdrop-filter, no pulsing dot) */}
      {!kioskMode && (
      <div className="absolute top-3 left-3 z-10 flex items-center gap-2 rounded-lg border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-3 py-1.5 shadow-md">
        <Compass className="w-4 h-4 text-cyan-500 shrink-0" />
        <div className="text-xs tabular-nums">
          <span className="font-semibold text-slate-900 dark:text-white">{map.name}</span>
          <span className="mx-1.5 text-slate-400 dark:text-zinc-600">·</span>
          <span className="text-slate-600 dark:text-zinc-400">
            {map.nodes.length} host{map.nodes.length === 1 ? '' : 's'}
          </span>
          {downNodes.length > 0 && (
            <>
              <span className="mx-1.5 text-slate-400 dark:text-zinc-600">·</span>
              <span className="font-medium text-rose-600 dark:text-rose-400">
                {downNodes.length} down
              </span>
            </>
          )}
        </div>
        <span className="ml-1 rounded px-1.5 py-0.5 text-[11px] font-medium bg-slate-100 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-neutral-800">
          {cameraMode === 'walk'
            ? pointerLocked
              ? 'Mouse Locked · Esc to Exit'
              : 'Drag or Click to Look'
            : 'Orbit Flyover'}
        </span>
      </div>
      )}

      {/* Collapsible Bottom Control Dock (opaque dark/light solid backing, centered along bottom edge) */}
      {!kioskMode && (
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 w-[min(96vw,1180px)]">
        <div className="rounded-xl border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl">
          <div
            className={`flex items-center justify-between gap-3 px-3 py-2 ${
              !dockCollapsed || (sceneMode === 'layers' && layerTiers.length > 0)
                ? 'border-b border-slate-200 dark:border-neutral-800'
                : ''
            }`}
          >
            <div className="flex items-center gap-2 flex-wrap">
              {/* Map Switcher */}
              <MapSelectorDropdown
                activeMap={map}
                maps={maps}
                onSelectMap={onSelectMap}
                onDeleteMap={onDeleteMap}
                direction="up"
                compact
              />

              {/* 3D Presentation Mode Switcher (Campus default, Layer Stack) */}
              <div
                className="inline-flex rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-100 dark:bg-neutral-900 p-0.5"
                role="group"
                aria-label="3D scene presentation"
              >
                <button
                  type="button"
                  onClick={() => handleChangeSceneMode('floor')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors whitespace-nowrap ${
                    sceneMode === 'floor'
                      ? 'bg-slate-900 text-white dark:bg-neutral-700 dark:text-white'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  Campus
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeSceneMode('layers')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors whitespace-nowrap ${
                    sceneMode === 'layers'
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  Layer Stack
                </button>
              </div>

              {/* Walk / Overview Mode Toggle */}
              <div className="inline-flex rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-100 dark:bg-neutral-900 p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowcaseActive(false);
                    setCameraMode('walk');
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors ${
                    cameraMode === 'walk'
                      ? 'bg-cyan-500 text-black'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Footprints className="w-3.5 h-3.5" />
                  Walk
                </button>
                <button
                  type="button"
                  onClick={() => setCameraMode('overview')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded cursor-pointer transition-colors ${
                    cameraMode === 'overview'
                      ? 'bg-cyan-500 text-black'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Orbit className="w-3.5 h-3.5" />
                  Flyover
                </button>
              </div>

              <button
                type="button"
                onClick={handleToggleShowcase}
                title={
                  sceneMode === 'layers'
                    ? 'Auto-orbit and cycle tier spotlights'
                    : 'Auto-orbit 3D topology showcase'
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  showcaseActive
                    ? 'border-sky-500 bg-sky-600 text-white'
                    : 'border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-800'
                }`}
              >
                {showcaseActive ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {showcaseActive ? 'Stop Tour' : 'Showcase'}
              </button>

              <button
                type="button"
                onClick={handleSnapshotPng}
                title="Save clean HUD-free PNG screenshot"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-800 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
              >
                <Camera className="w-3.5 h-3.5" />
                Snapshot
              </button>

              {/* Jump to Host Dropdown */}
              {map.nodes.length > 0 && (
                <select
                  aria-label="Teleport to host"
                  value={selectedNodeId ?? ''}
                  onChange={(e) => {
                    if (e.target.value) focusHost(e.target.value);
                  }}
                  className="text-xs rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-800 dark:text-zinc-200 px-2.5 py-1.5 max-w-[165px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
                >
                  <option value="">Walk to Host…</option>
                  {map.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.hostname} ({n.ip})
                    </option>
                  ))}
                </select>
              )}

              {downNodes.length > 0 && (
                <button
                  type="button"
                  onClick={focusNextDownHost}
                  title="Jump to next down host"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-300 hover:bg-rose-500/25 cursor-pointer tabular-nums whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Down ({downNodes.length})
                </button>
              )}

              <button
                type="button"
                onClick={resetSpawn}
                title="Reset Spawn Position"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-800 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>

            <button
              type="button"
              onClick={() => setDockCollapsed((c) => !c)}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white cursor-pointer shrink-0"
            >
              {dockCollapsed ? (
                <>
                  Show Dock <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Hide (H) <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>

          {/* Interactive Layer Focus Strip (Layer Stack mode only) */}
          {sceneMode === 'layers' && layerTiers.length > 0 && (
            <div
              className={`px-3 py-1.5 bg-slate-50 dark:bg-neutral-900 flex items-center gap-1.5 flex-wrap text-xs ${
                dockCollapsed
                  ? 'rounded-b-xl'
                  : 'border-b border-slate-200 dark:border-neutral-800'
              }`}
            >
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-zinc-400 mr-1">
                Focus Tier
              </span>
              <button
                type="button"
                onClick={() => handleFocusTier(null)}
                className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                  focusedTier === null
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-black'
                    : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-neutral-800'
                }`}
              >
                All Tiers
              </button>
              {[...layerTiers].reverse().map((tier) => {
                const isFocused = focusedTier === tier.index;
                return (
                  <button
                    key={tier.code}
                    type="button"
                    onClick={() => handleFocusTier(tier.index)}
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                      isFocused
                        ? 'bg-slate-900 text-white dark:bg-neutral-700 dark:text-white'
                        : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-neutral-800'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-xs shrink-0"
                      style={{ backgroundColor: tier.accent }}
                      aria-hidden="true"
                    />
                    <span>{tier.shortLabel}</span>
                    <span className="font-mono text-[10.5px] opacity-70 tabular-nums">
                      {tier.count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {!dockCollapsed && (
            <div className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              {selectedNode ? (
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-100 dark:bg-neutral-900 flex items-center justify-center text-cyan-600 dark:text-cyan-400 shrink-0">
                    <DeviceIcon role={selectedNode.role} className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-slate-900 dark:text-white truncate">
                        {selectedNode.hostname}
                      </span>
                      <span className="font-mono text-cyan-700 dark:text-cyan-400">
                        {selectedNode.ip}
                      </span>
                      <span className={`font-medium ${STATUS_META[selectedNode.status].textClass}`}>
                        {STATUS_META[selectedNode.status].label}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-zinc-400 truncate">
                      {ROLE_LABELS[selectedNode.role]} · {selectedNode.subnet}
                      {selectedNode.services.length > 0
                        ? ` · Ports: ${selectedNode.services
                            .slice(0, 4)
                            .map((s) => s.port)
                            .join(', ')}`
                        : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleInspector(!inspectorOpen)}
                    className="ml-auto sm:ml-2 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-900 text-white dark:bg-cyan-500 dark:text-black font-medium hover:opacity-90 cursor-pointer shrink-0"
                  >
                    <PanelRightOpen className="w-3.5 h-3.5" />
                    {inspectorOpen ? 'Hide Inspector' : 'Inspect Host'}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 text-slate-600 dark:text-zinc-400">
                  <span>Click any 3D device to open its Host Inspector right here.</span>
                  {map.nodes.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectNode(map.nodes[0].id);
                        onToggleInspector(true);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-800 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-neutral-800 font-medium cursor-pointer shrink-0"
                    >
                      <PanelRightOpen className="w-3 h-3" />
                      Open Inspector
                    </button>
                  )}
                </div>
              )}

              <div className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono whitespace-nowrap shrink-0">
                {cameraMode === 'overview'
                  ? 'WASD/Arrows Move · R/F or Space/C Up/Down · Q/E Orbit · Shift Fast'
                  : sceneMode === 'layers'
                    ? 'WASD/Arrows Move · R/F or Space/C Up/Down · Q/E Turn · Shift Fast'
                    : 'WASD/Arrows Move · Q/E Turn · Shift Sprint · Space Jump'}
              </div>
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
