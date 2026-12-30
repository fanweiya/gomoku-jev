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

function isMeshLike(value: unknown): value is MeshLike {
  return typeof value === 'object' && value !== null
    && 'isMesh' in value && value.isMesh === true;
}

function isTextureLike(value: unknown): value is TextureLike {
  return typeof value === 'object' && value !== null
    && 'isTexture' in value && value.isTexture === true
    && 'dispose' in value && typeof value.dispose === 'function';
}

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object: THREE.Object3D) => {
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
