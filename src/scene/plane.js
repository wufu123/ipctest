import * as THREE from 'three';

/** 低多边形战斗机模型（机头朝 +Z） */
export function createPlane(hex) {
  const group = new THREE.Group();
  const model = new THREE.Group();
  group.add(model);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: hex, metalness: 0.5, roughness: 0.35, flatShading: true,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x1f262e, metalness: 0.7, roughness: 0.4, flatShading: true,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x10293c, metalness: 0.95, roughness: 0.1, transparent: true, opacity: 0.85,
  });
  const accent = new THREE.MeshStandardMaterial({
    color: 0xf2f4ee, metalness: 0.3, roughness: 0.5, flatShading: true,
  });

  // 机身
  const fuselage = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.4, 4, 8), bodyMat);
  fuselage.rotation.x = Math.PI / 2;
  fuselage.castShadow = true;
  model.add(fuselage);

  // 机头
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.088, 0.2, 8), bodyMat);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 0.36;
  nose.castShadow = true;
  model.add(nose);

  // 座舱
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), glassMat);
  canopy.scale.set(0.95, 0.8, 2.0);
  canopy.position.set(0, 0.075, 0.05);
  model.add(canopy);

  // 主翼（后掠）
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.1);
  wingShape.lineTo(0.5, -0.1);
  wingShape.lineTo(0.5, -0.19);
  wingShape.lineTo(0, -0.13);
  wingShape.lineTo(-0.5, -0.19);
  wingShape.lineTo(-0.5, -0.1);
  wingShape.closePath();
  const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.026, bevelEnabled: false });
  wingGeo.rotateX(Math.PI / 2);
  wingGeo.translate(0, 0.013, 0);
  const wings = new THREE.Mesh(wingGeo, bodyMat);
  wings.position.z = -0.02;
  wings.castShadow = true;
  model.add(wings);

  // 翼尖识别条
  const tipMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  [-1, 1].forEach((side) => {
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.03, 0.05), tipMat);
    tip.position.set(side * 0.47, 0.015, -0.13);
    model.add(tip);
  });

  // 尾翼
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.19, 0.16), accent);
  fin.position.set(0, 0.1, -0.25);
  fin.rotation.x = -0.18;
  fin.castShadow = true;
  model.add(fin);

  const stab = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.024, 0.11), bodyMat);
  stab.position.set(0, 0.01, -0.27);
  stab.castShadow = true;
  model.add(stab);

  // 螺旋桨
  const prop = new THREE.Group();
  const hub = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), darkMat);
  prop.add(hub);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.36, 0.012), darkMat);
  prop.add(blade);
  const blade2 = blade.clone();
  blade2.rotation.z = Math.PI / 2;
  prop.add(blade2);
  const blur = new THREE.Mesh(
    new THREE.CircleGeometry(0.19, 20),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, side: THREE.DoubleSide }),
  );
  prop.add(blur);
  prop.position.z = 0.46;
  model.add(prop);

  // 航行灯
  const lightL = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 6, 5),
    new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
  );
  lightL.position.set(-0.49, 0.02, -0.12);
  model.add(lightL);
  const lightR = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 6, 5),
    new THREE.MeshBasicMaterial({ color: 0x30ff7a }),
  );
  lightR.position.set(0.49, 0.02, -0.12);
  model.add(lightR);

  // 尾焰
  const flame = new THREE.Mesh(
    new THREE.ConeGeometry(0.05, 0.22, 6),
    new THREE.MeshBasicMaterial({ color: 0x8ed8ff, transparent: true, opacity: 0.5 }),
  );
  flame.rotation.x = -Math.PI / 2;
  flame.position.z = -0.4;
  model.add(flame);

  group.scale.setScalar(0.92);
  return { group, model, prop, flame };
}
