import * as THREE from 'three';
import type { NetworkNode } from '../types/network';
import { ROLE_CHIP_STYLES, STATUS_META } from '../components/DeviceIcon';
import {
  createDeviceSignTexture,
  createRackFrontTexture,
  createScreenDisplayTexture,
} from './textures';

export interface Device3DAssembly {
  group: THREE.Group;
  colliderRadius: number;
  height: number;
  isDown: boolean;
  accentRing: THREE.Mesh;
  signMesh: THREE.Mesh;
  beaconMesh?: THREE.Object3D;
  statusMat: THREE.MeshStandardMaterial;
  downAlertMats: Array<THREE.MeshBasicMaterial | THREE.LineBasicMaterial>;
  dispose: () => void;
}

export interface SharedDeviceResources {
  contactShadowTex: THREE.Texture;
  isDark: boolean;
  maxAnisotropy: number;
  plinthMat: THREE.MeshStandardMaterial;
  darkChassisMat: THREE.MeshStandardMaterial;
  brushedSteelMat: THREE.MeshStandardMaterial;
  matteTrimMat: THREE.MeshStandardMaterial;
}

function tagInteractive(obj: THREE.Object3D, nodeId: string) {
  obj.traverse((child) => {
    child.userData.nodeId = nodeId;
    if ((child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
}

export function buildDeviceAssembly(
  node: NetworkNode,
  shared: SharedDeviceResources
): Device3DAssembly {
  const group = new THREE.Group();
  group.name = `node-${node.id}`;
  group.userData.nodeId = node.id;

  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const disposableTexs: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMats.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    disposableTexs.push(t);
    return t;
  };

  const isDown = node.status === 'down';
  const roleStyle = ROLE_CHIP_STYLES[node.role];
  const statusStroke = isDown ? '#ff2a43' : STATUS_META[node.status].strokeColor;

  const accentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isDown ? '#ff2a43' : roleStyle.accentHex,
      emissive: isDown ? '#dc2626' : roleStyle.pinHex,
      emissiveIntensity: isDown ? 0.65 : 0.85,
      roughness: 0.25,
      metalness: 0.15,
    })
  );

  const statusMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: statusStroke,
      emissive: statusStroke,
      emissiveIntensity: isDown ? 1.8 : 1.0,
      roughness: 0.22,
      metalness: 0.1,
    })
  );

  // Contact shadow plane grounded slightly above floor (y = 0.025) to prevent z-fighting
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: shared.contactShadowTex,
      transparent: true,
      opacity: shared.isDark ? 0.8 : 0.55,
      depthWrite: false,
    })
  );
  const shadowPlane = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(3.2, 3.2)), shadowMat);
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.025;
  group.add(shadowPlane);

  // Floor status selection ring (y = 0.035)
  const accentRing = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(isDown ? 1.12 : 1.18, isDown ? 1.44 : 1.32, 36)),
    trackMat(
      new THREE.MeshBasicMaterial({
        color: statusStroke,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: isDown ? 0.95 : 0.65,
      })
    )
  );
  accentRing.rotation.x = -Math.PI / 2;
  accentRing.position.y = 0.035;
  group.add(accentRing);

  const hardware = new THREE.Group();
  let modelHeight = 2.4;
  let colliderRadius = 1.05;
  let beaconMesh: THREE.Object3D | undefined;

  if (node.role === 'server' || node.role === 'storage') {
    const isStorage = node.role === 'storage';
    const w = isStorage ? 1.5 : 1.2;
    const h = isStorage ? 2.15 : 2.65;
    const d = 1.25;
    modelHeight = h;
    colliderRadius = 1.1;

    const plinth = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(w + 0.25, 0.14, d + 0.25)),
      shared.plinthMat
    );
    plinth.position.y = 0.07;
    hardware.add(plinth);

    const cabinet = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(w, h - 0.2, d)),
      shared.darkChassisMat
    );
    cabinet.position.y = 0.14 + (h - 0.2) / 2;
    hardware.add(cabinet);

    const frontTex = trackTex(createRackFrontTexture(roleStyle.accentHex, statusStroke));
    const frontMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: frontTex,
        roughness: 0.38,
        metalness: 0.55,
      })
    );
    const frontFace = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(w - 0.14, h - 0.34)), frontMat);
    frontFace.position.set(0, 0.14 + (h - 0.2) / 2, d / 2 + 0.01);
    hardware.add(frontFace);

    // Side steel structural rails
    const railGeo = trackGeo(new THREE.BoxGeometry(0.08, h - 0.12, d + 0.04));
    const leftRail = new THREE.Mesh(railGeo, shared.brushedSteelMat);
    leftRail.position.set(-w / 2 + 0.02, 0.14 + (h - 0.12) / 2, 0);
    const rightRail = new THREE.Mesh(railGeo, shared.brushedSteelMat);
    rightRail.position.set(w / 2 - 0.02, 0.14 + (h - 0.12) / 2, 0);
    hardware.add(leftRail, rightRail);

    // Top status visor strip
    const topStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w - 0.24, 0.06, 0.12)), statusMat);
    topStrip.position.set(0, h - 0.02, d / 2 - 0.08);
    hardware.add(topStrip);

    // Roof cooling fan shrouds
    const fanGeo = trackGeo(new THREE.CylinderGeometry(0.22, 0.24, 0.08, 18));
    const fan1 = new THREE.Mesh(fanGeo, shared.matteTrimMat);
    fan1.position.set(-0.24, h - 0.02, -0.15);
    const fan2 = new THREE.Mesh(fanGeo, shared.matteTrimMat);
    fan2.position.set(0.24, h - 0.02, -0.15);
    hardware.add(fan1, fan2);
  } else if (node.role === 'database') {
    modelHeight = 2.45;
    colliderRadius = 1.05;

    const base = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.95, 1.05, 0.18, 28)),
      shared.plinthMat
    );
    base.position.y = 0.09;
    hardware.add(base);

    const drumGeo = trackGeo(new THREE.CylinderGeometry(0.76, 0.76, 0.52, 28));
    const ringGeo = trackGeo(new THREE.TorusGeometry(0.77, 0.045, 10, 32));
    for (let i = 0; i < 3; i++) {
      const y = 0.46 + i * 0.64;
      const drum = new THREE.Mesh(drumGeo, shared.darkChassisMat);
      drum.position.y = y;
      hardware.add(drum);

      const collar = new THREE.Mesh(ringGeo, i === 1 ? accentMat : shared.brushedSteelMat);
      collar.rotation.x = Math.PI / 2;
      collar.position.y = y + 0.26;
      hardware.add(collar);
    }

    const coreCap = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.45, 0.68, 0.18, 24)),
      shared.brushedSteelMat
    );
    coreCap.position.y = 2.15;
    hardware.add(coreCap);

    const beacon = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.22, 0.22, 0.1, 20)), statusMat);
    beacon.position.y = 2.28;
    hardware.add(beacon);
    beaconMesh = beacon;
  } else if (node.role === 'firewall') {
    modelHeight = 2.4;
    colliderRadius = 1.08;

    const plinth = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.5, 0.16, 1.1)), shared.plinthMat);
    plinth.position.y = 0.08;
    hardware.add(plinth);

    const wallBody = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.36, 1.85, 0.78)), shared.darkChassisMat);
    wallBody.position.y = 1.08;
    hardware.add(wallBody);

    // Armored front shield panel
    const shieldMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#881337',
        roughness: 0.42,
        metalness: 0.65,
      })
    );
    const shield = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.06, 1.4, 0.12)), shieldMat);
    shield.position.set(0, 1.12, 0.42);
    hardware.add(shield);

    const visor = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.84, 0.12, 0.06)), statusMat);
    visor.position.set(0, 1.56, 0.5);
    hardware.add(visor);

    // Rear heat fins
    const finGeo = trackGeo(new THREE.BoxGeometry(0.08, 1.55, 0.18));
    for (let f = -2; f <= 2; f++) {
      const fin = new THREE.Mesh(finGeo, shared.brushedSteelMat);
      fin.position.set(f * 0.24, 1.1, -0.45);
      hardware.add(fin);
    }
  } else if (node.role === 'router' || node.role === 'switch') {
    const isRouter = node.role === 'router';
    modelHeight = isRouter ? 2.15 : 1.75;
    colliderRadius = 1.0;

    const pedestal = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.55, 0.72, 0.85, 20)),
      shared.plinthMat
    );
    pedestal.position.y = 0.425;
    hardware.add(pedestal);

    const deck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.48, 0.42, 1.02)), shared.darkChassisMat);
    deck.position.y = 1.06;
    hardware.add(deck);

    const faceplate = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.32, 0.26, 0.06)), shared.brushedSteelMat);
    faceplate.position.set(0, 1.06, 0.52);
    hardware.add(faceplate);

    const ledBar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.12, 0.06, 0.04)), accentMat);
    ledBar.position.set(0, 1.12, 0.56);
    hardware.add(ledBar);

    if (isRouter) {
      const antGeo = trackGeo(new THREE.CylinderGeometry(0.03, 0.045, 0.75, 10));
      for (const sx of [-0.55, 0.55]) {
        const ant = new THREE.Mesh(antGeo, shared.matteTrimMat);
        ant.position.set(sx, 1.62, -0.32);
        ant.rotation.z = sx < 0 ? 0.12 : -0.12;
        hardware.add(ant);
      }
    } else {
      // Port grid blocks on switch
      const portGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.08, 0.04));
      for (let p = -3; p <= 3; p++) {
        const port = new THREE.Mesh(portGeo, shared.matteTrimMat);
        port.position.set(p * 0.17, 1.0, 0.55);
        hardware.add(port);
      }
    }
  } else if (node.role === 'load_balancer') {
    modelHeight = 2.25;
    colliderRadius = 1.08;

    const plinth = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.65, 0.16, 1.1)), shared.plinthMat);
    plinth.position.y = 0.08;
    hardware.add(plinth);

    const towerGeo = trackGeo(new THREE.BoxGeometry(0.46, 1.65, 0.85));
    const leftTower = new THREE.Mesh(towerGeo, shared.darkChassisMat);
    leftTower.position.set(-0.46, 0.98, 0);
    const rightTower = new THREE.Mesh(towerGeo, shared.darkChassisMat);
    rightTower.position.set(0.46, 0.98, 0);
    hardware.add(leftTower, rightTower);

    // Bridge arch connecting twin balancers
    const bridge = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.42, 0.24, 0.6)), shared.brushedSteelMat);
    bridge.position.set(0, 1.88, 0);
    hardware.add(bridge);

    const corePrism = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.24, 0)), accentMat);
    corePrism.position.set(0, 1.15, 0);
    hardware.add(corePrism);
    beaconMesh = corePrism;
  } else if (node.role === 'access_point') {
    modelHeight = 2.15;
    colliderRadius = 0.85;

    const pole = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.1, 0.22, 1.65, 16)), shared.plinthMat);
    pole.position.y = 0.825;
    hardware.add(pole);

    const domeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f1f5f9',
        roughness: 0.3,
        metalness: 0.1,
      })
    );
    const disc = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.68, 0.58, 0.18, 28)), domeMat);
    disc.position.y = 1.72;
    hardware.add(disc);

    const halo = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.48, 0.04, 10, 32)), accentMat);
    halo.rotation.x = Math.PI / 2;
    halo.position.y = 1.82;
    hardware.add(halo);
    beaconMesh = halo;
  } else if (node.role === 'cloud_gateway') {
    modelHeight = 2.7;
    colliderRadius = 1.05;

    const base = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.75, 0.92, 0.24, 6)), shared.plinthMat);
    base.position.y = 0.12;
    hardware.add(base);

    const pylon = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.28, 0.42, 1.25, 6)), shared.darkChassisMat);
    pylon.position.y = 0.86;
    hardware.add(pylon);

    const orb = new THREE.Mesh(trackGeo(new THREE.IcosahedronGeometry(0.44, 1)), accentMat);
    orb.position.y = 2.02;
    hardware.add(orb);
    beaconMesh = orb;

    const ring = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.76, 0.04, 10, 36)), shared.brushedSteelMat);
    ring.position.y = 2.02;
    ring.rotation.x = Math.PI / 3;
    hardware.add(ring);
  } else if (node.role === 'workstation' || node.role === 'laptop') {
    const isLaptop = node.role === 'laptop';
    modelHeight = 1.95;
    colliderRadius = 0.95;

    // Desk stand
    const leg = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.14, 0.24, 0.95, 14)), shared.plinthMat);
    leg.position.y = 0.475;
    hardware.add(leg);

    const deskTop = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.5, 0.1, 0.95)), shared.brushedSteelMat);
    deskTop.position.y = 0.98;
    hardware.add(deskTop);

    const screenTex = trackTex(createScreenDisplayTexture(node.hostname, `${node.ip} · ${node.os}`, roleStyle.accentHex));
    const screenMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: screenTex,
        emissiveMap: screenTex,
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: 0.45,
        roughness: 0.18,
        metalness: 0.1,
      })
    );

    if (isLaptop) {
      const baseDeck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, 0.06, 0.65)), shared.darkChassisMat);
      baseDeck.position.set(0, 1.06, 0.08);
      hardware.add(baseDeck);

      const lidGroup = new THREE.Group();
      lidGroup.position.set(0, 1.09, -0.23);
      lidGroup.rotation.x = -0.3;

      const lidBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.95, 0.62, 0.04)), shared.darkChassisMat);
      lidBack.position.set(0, 0.31, 0);
      const lidScreen = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.86, 0.54)), screenMat);
      lidScreen.position.set(0, 0.31, 0.024);
      lidGroup.add(lidBack, lidScreen);
      hardware.add(lidGroup);
    } else {
      // Desktop Monitor + mini tower
      const tower = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 0.55, 0.52)), shared.darkChassisMat);
      tower.position.set(-0.5, 1.3, -0.05);
      hardware.add(tower);

      const monitorStand = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.14, 0.35, 0.1)), shared.matteTrimMat);
      monitorStand.position.set(0.16, 1.2, -0.18);
      hardware.add(monitorStand);

      const bezel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.06, 0.66, 0.06)), shared.darkChassisMat);
      bezel.position.set(0.16, 1.54, -0.12);
      hardware.add(bezel);

      const panel = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.98, 0.58)), screenMat);
      panel.position.set(0.16, 1.54, -0.085);
      hardware.add(panel);
    }
  } else if (node.role === 'phone') {
    modelHeight = 1.9;
    colliderRadius = 0.8;

    const pedestal = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.28, 0.42, 0.95, 20)), shared.plinthMat);
    pedestal.position.y = 0.475;
    hardware.add(pedestal);

    const cradle = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.62, 0.1, 0.52)), shared.brushedSteelMat);
    cradle.position.y = 1.0;
    hardware.add(cradle);

    const phoneGroup = new THREE.Group();
    phoneGroup.position.set(0, 1.36, 0);
    phoneGroup.rotation.x = -0.22;

    const body = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.46, 0.88, 0.06)), shared.darkChassisMat);
    const screenTex = trackTex(createScreenDisplayTexture(node.hostname, node.ip, roleStyle.accentHex));
    const oled = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(0.4, 0.78)),
      trackMat(
        new THREE.MeshStandardMaterial({
          map: screenTex,
          emissiveMap: screenTex,
          emissive: new THREE.Color('#ffffff'),
          emissiveIntensity: 0.5,
          roughness: 0.12,
          metalness: 0.15,
        })
      )
    );
    oled.position.z = 0.034;
    phoneGroup.add(body, oled);
    hardware.add(phoneGroup);
  } else {
    // IoT / Sensor bollard
    modelHeight = 1.85;
    colliderRadius = 0.8;

    const base = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.42, 0.52, 0.25, 16)), shared.plinthMat);
    base.position.y = 0.125;
    hardware.add(base);

    const body = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.28, 0.34, 1.15, 16)), shared.darkChassisMat);
    body.position.y = 0.82;
    hardware.add(body);

    const collar = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.31, 0.31, 0.14, 16)), accentMat);
    collar.position.y = 1.35;
    hardware.add(collar);

    const dome = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.26, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2)), statusMat);
    dome.position.y = 1.42;
    hardware.add(dome);
    beaconMesh = dome;
  }

  group.add(hardware);

  // Floating nameplate above hardware with FrontSide front + 180°-rotated back plane so text always reads forward from both sides
  const signTex = trackTex(createDeviceSignTexture(node, shared.isDark, shared.maxAnisotropy));
  const signMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: signTex,
      transparent: true,
      side: THREE.FrontSide,
    })
  );
  const signGeo = trackGeo(new THREE.PlaneGeometry(2.45, 1.225));
  const signMesh = new THREE.Mesh(signGeo, signMat);
  signMesh.position.set(0, modelHeight + 0.92, 0);

  const backSignMesh = new THREE.Mesh(signGeo, signMat);
  backSignMesh.position.set(0, 0, -0.006);
  backSignMesh.rotation.y = Math.PI;
  backSignMesh.userData.nodeId = node.id;
  signMesh.add(backSignMesh);
  group.add(signMesh);

  // Thin vertical pylon mast connecting device top to nameplate
  const mast = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.02, 0.02, 0.32, 8)),
    shared.brushedSteelMat
  );
  mast.position.set(0, modelHeight + 0.16, 0);
  group.add(mast);

  const downAlertMats: Array<THREE.MeshBasicMaterial | THREE.LineBasicMaterial> = [];

  if (isDown) {
    // 1. Flashing red architectural frame around the overhead nameplate (billboards with signMesh)
    const signFrameMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ff2a43',
        transparent: true,
        opacity: 0.96,
        side: THREE.DoubleSide,
      })
    );
    downAlertMats.push(signFrameMat);

    const borderThick = 0.075;
    const frameW = 2.58;
    const frameH = 1.34;
    const hBarGeo = trackGeo(new THREE.BoxGeometry(frameW, borderThick, 0.035));
    const vBarGeo = trackGeo(new THREE.BoxGeometry(borderThick, frameH - borderThick * 2, 0.035));

    const topBar = new THREE.Mesh(hBarGeo, signFrameMat);
    topBar.position.set(0, frameH / 2 - borderThick / 2, 0);
    const botBar = new THREE.Mesh(hBarGeo, signFrameMat);
    botBar.position.set(0, -frameH / 2 + borderThick / 2, 0);
    const leftBar = new THREE.Mesh(vBarGeo, signFrameMat);
    leftBar.position.set(-frameW / 2 + borderThick / 2, 0, 0);
    const rightBar = new THREE.Mesh(vBarGeo, signFrameMat);
    rightBar.position.set(frameW / 2 - borderThick / 2, 0, 0);
    signMesh.add(topBar, botBar, leftBar, rightBar);

    // 2. Flashing red 3D wireframe alarm frame enclosing the downed hardware chassis
    const cageSpan = Math.max(1.75, colliderRadius * 1.85);
    const cageH = modelHeight + 0.16;
    const cageLineMat = trackMat(
      new THREE.LineBasicMaterial({
        color: '#ff2a43',
        transparent: true,
        opacity: 0.95,
      })
    );
    downAlertMats.push(cageLineMat);
    const cageBoxGeo = new THREE.BoxGeometry(cageSpan, cageH, cageSpan);
    const cageEdges = trackGeo(new THREE.EdgesGeometry(cageBoxGeo));
    cageBoxGeo.dispose();
    const cageWire = new THREE.LineSegments(cageEdges, cageLineMat);
    cageWire.position.y = cageH / 2 + 0.04;
    group.add(cageWire);

    // 3. Bright red plinth alarm collar framing the device base
    const collarBarMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ff2a43',
        transparent: true,
        opacity: 0.92,
      })
    );
    downAlertMats.push(collarBarMat);
    const baseEdgeGeo = trackGeo(new THREE.BoxGeometry(cageSpan + 0.06, 0.08, 0.08));
    const baseSideGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.08, cageSpan + 0.06));
    const fBase = new THREE.Mesh(baseEdgeGeo, collarBarMat);
    fBase.position.set(0, 0.08, cageSpan / 2);
    const bBase = new THREE.Mesh(baseEdgeGeo, collarBarMat);
    bBase.position.set(0, 0.08, -cageSpan / 2);
    const lBase = new THREE.Mesh(baseSideGeo, collarBarMat);
    lBase.position.set(-cageSpan / 2, 0.08, 0);
    const rBase = new THREE.Mesh(baseSideGeo, collarBarMat);
    rBase.position.set(cageSpan / 2, 0.08, 0);
    group.add(fBase, bBase, lBase, rBase);
  }

  tagInteractive(hardware, node.id);
  signMesh.userData.nodeId = node.id;
  accentRing.userData.nodeId = node.id;

  return {
    group,
    colliderRadius,
    height: modelHeight,
    isDown,
    accentRing,
    signMesh,
    beaconMesh,
    statusMat,
    downAlertMats,
    dispose: () => {
      disposableGeos.forEach((g) => g.dispose());
      disposableMats.forEach((m) => m.dispose());
      disposableTexs.forEach((t) => t.dispose());
    },
  };
}
