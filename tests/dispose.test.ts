import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { disposeObject3D } from '../src/utils/dispose';

describe('disposeObject3D', () => {
  it('释放网格几何体、灯光与阴影贴图', () => {
    const scene = new THREE.Scene();

    const table = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshStandardMaterial(),
    );
    scene.add(table);

    const hemisphere = new THREE.HemisphereLight(0xffffff, 0x444444, 1.6);
    scene.add(hemisphere);

    const sun = new THREE.DirectionalLight(0xfff2d8, 2.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    // 渲染器平时负责创建阴影贴图；单测里手工挂上同尺寸的渲染目标
    sun.shadow.map = new THREE.WebGLRenderTarget(2048, 2048);
    scene.add(sun);

    let tableDisposed = 0;
    let hemisphereDisposed = 0;
    let sunDisposed = 0;
    let shadowMapDisposed = 0;
    table.geometry.addEventListener('dispose', () => tableDisposed++);
    hemisphere.addEventListener('dispose', () => hemisphereDisposed++);
    sun.addEventListener('dispose', () => sunDisposed++);
    sun.shadow.map.addEventListener('dispose', () => shadowMapDisposed++);

    disposeObject3D(scene);

    expect(tableDisposed).toBe(1);
    expect(hemisphereDisposed).toBe(1);
    expect(sunDisposed).toBe(1);
    expect(shadowMapDisposed).toBe(1);
  });
});
