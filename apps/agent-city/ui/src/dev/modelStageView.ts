import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** Isolated renderer shared by the standalone model previews. */
export function createModelStageView(container: HTMLElement, fieldOfView: number, near: number, far: number) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fieldOfView, 1, near, far);
  const controls = new OrbitControls(camera, renderer.domElement);
  return { renderer, scene, camera, controls, dispose() {
    controls.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  } };
}
