import * as THREE from 'three';

type MeshLike = THREE.Object3D & {
  isMesh: true;
  geometry?: THREE.BufferGeometry;
  material?: THREE.Material | THREE.Material[];
};

type TextureLike = {
  isTexture: true;
  dispose: () => void;
};

type LightLike = THREE.Object3D & {
  isLight: true;
  dispose: () => void;
};

function isMeshLike(value: unknown): value is MeshLike {
  return typeof value === 'object' && value !== null
    && 'isMesh' in value && value.isMesh === true;
}

function isLightLike(value: unknown): value is LightLike {
  return typeof value === 'object' && value !== null
    && 'isLight' in value && value.isLight === true
    && 'dispose' in value && typeof value.dispose === 'function';
}

function isTextureLike(value: unknown): value is TextureLike {
  return typeof value === 'object' && value !== null
    && 'isTexture' in value && value.isTexture === true
    && 'dispose' in value && typeof value.dispose === 'function';
}

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object: THREE.Object3D) => {
    // 灯光也要释放：DirectionalLight.dispose() 连带释放阴影贴图（shadow.map）
    if (isLightLike(object)) {
      object.dispose();
      return;
    }
    if (!isMeshLike(object)) {
      return;
    }
    if (object.geometry) {
      object.geometry.dispose();
    }

    const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
    for (const material of materials) {
      disposeMaterial(material);
    }
  });
}

function disposeMaterial(material: THREE.Material): void {
  const values = Object.values(material as unknown as Record<string, unknown>);
  for (const value of values) {
    if (isTextureLike(value)) {
      value.dispose();
    }
  }
  material.dispose();
}
