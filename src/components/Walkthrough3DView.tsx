import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  Footprints,
  Orbit,
  PanelRightOpen,
  RotateCcw,
} from 'lucide-react';
import type { NetworkNode, TopologyMap } from '../types/network';
import { DeviceIcon, ROLE_LABELS, STATUS_META } from './DeviceIcon';
import { MapSelectorDropdown } from './MapSelectorDropdown';
import { buildTopologyWorld, type BuiltTopologyWorld } from '../three/buildTopologyWorld';

interface Walkthrough3DViewProps {
  map: TopologyMap;
  maps: TopologyMap[];
  selectedNodeId: string | null;
  inspectorOpen: boolean;
  isDark: boolean;
  onSelectMap: (mapId: string) => void;
  onDeleteMap: (mapId: string) => void;
  onSelectNode: (nodeId: string | null) => void;
  onToggleInspector: (open?: boolean) => void;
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
  onSelectMap,
  onDeleteMap,
  onSelectNode,
  onToggleInspector,
}: Walkthrough3DViewProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('walk');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [pointerLocked, setPointerLocked] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  const cameraModeRef = useRef<CameraMode>('walk');
  cameraModeRef.current = cameraMode;

  const selectedNodeIdRef = useRef<string | null>(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;

  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  const mapRef = useRef<TopologyMap>(map);
  mapRef.current = map;

  // Only rebuild the entire WebGL scene when structural topology or theme changes
  // (prevents full context tear-down on 15s monitoring polls or status updates).
  const sceneSignature = useMemo(() => {
    const nodeSig = map.nodes
      .map((n) => `${n.id}:${n.role}:${Math.round(n.x)}:${Math.round(n.y)}:${n.subnet}:${n.hostname}:${n.ip}:${n.status}`)
      .join('|');
    const linkSig = map.links
      .map((l) => `${l.id}:${l.source}>${l.target}:${l.type}`)
      .join('|');
    return `${map.id}::${isDark ? 'd' : 'l'}::${nodeSig}::${linkSig}`;
  }, [map.id, map.nodes, map.links, isDark]);

  // Imperative bridge refs for teleporting/resetting from React controls
  const worldRef = useRef<BuiltTopologyWorld | null>(null);
  const lastMapIdRef = useRef<string | null>(null);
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

  // Trigger smooth teleport in front of a chosen host
  const focusHost = (nodeId: string) => {
    const world = worldRef.current;
    if (!world) return;
    const nodePos = world.nodePositions.get(nodeId);
    if (!nodePos) return;

    onSelectNode(nodeId);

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

    const camera = new THREE.PerspectiveCamera(62, width / height, 0.12, 260);
    camera.rotation.order = 'YXZ';

    const currentMap = mapRef.current;
    const world = buildTopologyWorld(currentMap, isDark, renderer.capabilities.getMaxAnisotropy());
    worldRef.current = world;
    scene.add(world.root);

    // Only reset player spawn when switching to a different map; preserve position during live host edits/probes
    const walkState = walkStateRef.current;
    if (lastMapIdRef.current !== currentMap.id) {
      lastMapIdRef.current = currentMap.id;
      walkState.pos.copy(world.spawnPosition);
      walkState.velX = 0;
      walkState.velZ = 0;
      walkState.velY = 0;
      walkState.grounded = true;
      walkState.yaw = world.spawnYaw;
      walkState.pitch = -0.05;
      walkState.bobPhase = 0;
      teleportTargetRef.current.active = false;
    }

    camera.position.copy(walkState.pos);
    camera.rotation.set(walkState.pitch, walkState.yaw, 0, 'YXZ');

    // OrbitControls for Overview Flyover toggle
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.07;
    orbit.maxPolarAngle = Math.PI / 2 - 0.04;
    orbit.minDistance = 4;
    orbit.maxDistance = Math.max(65, world.boundsRadius * 2.2);
    orbit.target.set(0, 1.2, 0);
    orbit.enabled = cameraModeRef.current === 'overview';
    if (orbit.enabled) {
      camera.position.set(0, Math.max(18, world.boundsRadius * 0.72), world.boundsRadius * 0.95);
      orbit.update();
    }

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Input handling (WASD + Arrows + Q/E yaw + Shift sprint + Space jump + PointerLock/Click-Drag fallback)
    const keys = new Set<string>();
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    let isDraggingLook = false;
    let dragDistance = 0;
    let lastPointerX = 0;
    let lastPointerY = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      keys.add(e.code);
      if (e.code === 'Space' && cameraModeRef.current === 'walk' && walkState.grounded) {
        walkState.velY = 5.4;
        walkState.grounded = false;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keys.delete(e.code);
    };

    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === renderer.domElement;
      setPointerLocked(locked);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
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
          orbit.target.set(0, 1.2, 0);
          camera.position.set(0, Math.max(18, world.boundsRadius * 0.72), world.boundsRadius * 0.95);
          orbit.update();
        } else {
          orbit.enabled = false;
          camera.position.copy(walkState.pos);
          camera.rotation.set(walkState.pitch, walkState.yaw, 0, 'YXZ');
        }
        prevMode = mode;
      }

      if (mode === 'walk') {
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

        // Keyboard yaw turning (Q/E or ArrowLeft/ArrowRight when not strafing)
        const turnSpeed = 1.9;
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
        if (keys.has('KeyW') || keys.has('ArrowUp')) fwdInput += 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) fwdInput -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) strafeInput += 1;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) strafeInput -= 1;

        if (fwdInput !== 0 || strafeInput !== 0) {
          tp.active = false;
        }

        _moveDir.set(0, 0, 0);
        _moveDir.addScaledVector(_forward, fwdInput);
        _moveDir.addScaledVector(_right, strafeInput);
        if (_moveDir.lengthSq() > 0) _moveDir.normalize();

        const isSprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
        const targetSpeed = isSprint ? 13.5 : 7.6;

        walkState.velX = THREE.MathUtils.damp(walkState.velX, _moveDir.x * targetSpeed, 11, dt);
        walkState.velZ = THREE.MathUtils.damp(walkState.velZ, _moveDir.z * targetSpeed, 11, dt);

        walkState.pos.x += walkState.velX * dt;
        walkState.pos.z += walkState.velZ * dt;

        // Vertical jump / ground gravity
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

        // Clamp within architectural campus bounds
        const rFromCenter = Math.hypot(walkState.pos.x, walkState.pos.z);
        const maxWalkR = world.boundsRadius + 3.5;
        if (rFromCenter > maxWalkR) {
          const ratio = maxWalkR / rFromCenter;
          walkState.pos.x *= ratio;
          walkState.pos.z *= ratio;
        }

        const speedMag = Math.hypot(walkState.velX, walkState.velZ);
        let bobOffset = 0;
        if (!reducedMotion && walkState.grounded && speedMag > 0.4) {
          walkState.bobPhase += dt * (isSprint ? 11 : 7.5);
          bobOffset = Math.sin(walkState.bobPhase) * 0.032 * Math.min(1, speedMag / 7);
        }

        camera.position.set(walkState.pos.x, walkState.pos.y + bobOffset, walkState.pos.z);
        camera.rotation.set(walkState.pitch, walkState.yaw, 0, 'YXZ');
      } else {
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
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      if (document.pointerLockElement === renderer.domElement) {
        document.exitPointerLock?.();
      }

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
      <div className="absolute top-3 left-3 z-10 flex items-center gap-2 rounded-lg border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-3 py-1.5 shadow-md">
        <Compass className="w-4 h-4 text-cyan-500 shrink-0" />
        <div className="text-xs">
          <span className="font-semibold text-slate-900 dark:text-white">{map.name}</span>
          <span className="mx-1.5 text-slate-400 dark:text-zinc-600">·</span>
          <span className="text-slate-600 dark:text-zinc-400">
            {map.nodes.length} host{map.nodes.length === 1 ? '' : 's'}
          </span>
        </div>
        <span className="ml-1 rounded px-1.5 py-0.5 text-[11px] font-medium bg-slate-100 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-neutral-800">
          {cameraMode === 'walk'
            ? pointerLocked
              ? 'Mouse Locked · Esc to Exit'
              : 'Drag or Click to Look'
            : 'Orbit Flyover'}
        </span>
      </div>

      {/* Collapsible Bottom Control Dock (opaque dark/light solid backing, centered along bottom edge) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 w-[min(96vw,880px)]">
        <div className="rounded-xl border border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-200 dark:border-neutral-800">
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

              {/* Walk / Overview Mode Toggle */}
              <div className="inline-flex rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-100 dark:bg-neutral-900 p-0.5">
                <button
                  type="button"
                  onClick={() => setCameraMode('walk')}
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

              {/* Jump to Host Dropdown */}
              {map.nodes.length > 0 && (
                <select
                  aria-label="Teleport to host"
                  value={selectedNodeId ?? ''}
                  onChange={(e) => {
                    if (e.target.value) focusHost(e.target.value);
                  }}
                  className="text-xs rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-800 dark:text-zinc-200 px-2.5 py-1.5 max-w-[200px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
                >
                  <option value="">Walk to Host…</option>
                  {map.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.hostname} ({n.ip})
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={resetSpawn}
                title="Reset Spawn Position"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-800 cursor-pointer"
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
                WASD/Arrows Move · Q/E Turn · Shift Sprint · Space Jump
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
