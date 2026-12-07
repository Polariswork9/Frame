import { AmbientLight, Box3, DirectionalLight, Group, LoadingManager, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { USDLoader } from 'three/addons/loaders/USDLoader.js';

let renderer;
const material = () => new MeshStandardMaterial({ color: 0xb5c99d, metalness: .12, roughness: .62 });

async function loadModel(src, path, localAsset) {
  const extension = path.split('?')[0].split('.').pop().toLowerCase();
  const manager = new LoadingManager();
  const marker = 'frame-model-local:';
  const isLocal = /^([a-z]:[\\/]|\\\\)/i.test(path);
  if (isLocal) {
    const directory = path.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
    manager.setURLModifier(url => {
      if (!url.startsWith(marker)) return url;
      const relative = decodeURIComponent(url.slice(marker.length));
      return localAsset(directory + '/' + relative);
    });
  }
  if (extension === 'glb' || extension === 'gltf') {
    const loader = new GLTFLoader(manager);
    if (isLocal) loader.setResourcePath(marker);
    return (await loader.loadAsync(src)).scene;
  }
  if (extension === 'obj') return new OBJLoader(manager).loadAsync(src);
  if (extension === 'fbx') {
    const loader = new FBXLoader(manager);
    if (isLocal) loader.setResourcePath(marker);
    return loader.loadAsync(src);
  }
  if (extension === '3mf') return new ThreeMFLoader(manager).loadAsync(src);
  if (extension === 'usdz') return new USDLoader(manager).loadAsync(src);
  const loader = extension === 'stl' ? new STLLoader(manager) : new PLYLoader(manager);
  const geometry = await loader.loadAsync(src);
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
  return new Mesh(geometry, material());
}

function disposeObject(object) {
  object.traverse(child => {
    child.geometry?.dispose();
    for (const material of [child.material].flat().filter(Boolean)) {
      for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
      material.dispose();
    }
  });
}

export async function mountModel(canvas, src, path, localAsset, orbitButton) {
  const model = await loadModel(src, path, localAsset);
  if (!canvas.isConnected) { disposeObject(model); return () => {}; }
  const bounds = new Box3().setFromObject(model);
  if (bounds.isEmpty()) { disposeObject(model); throw new Error('Model contains no visible geometry.'); }
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  const root = new Group();
  root.add(model);
  const scale = 2.8 / Math.max(size.x, size.y, size.z);
  model.position.sub(center);
  root.scale.setScalar(scale);
  const scene = new Scene();
  scene.add(root, new AmbientLight(0xe9f1d9, 2.2));
  const light = new DirectionalLight(0xfff2e0, 3.2);
  light.position.set(4, 7, 5);
  scene.add(light);
  const camera = new PerspectiveCamera(38, 1, .1, 100);
  camera.position.set(4.6, 3.4, 5.3);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enabled = false;
  controls.update();
  const context = canvas.getContext('2d');
  renderer ||= new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });

  let queued = 0;
  const schedule = () => {
    if (queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      if (!canvas.isConnected) return;
      const width = Math.max(1, Math.min(canvas.clientWidth, 920));
      const height = Math.max(1, Math.min(canvas.clientHeight, 920));
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      renderer.render(scene, camera);
      canvas.width = width;
      canvas.height = height;
      context.drawImage(renderer.domElement, 0, 0);
    });
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(canvas);
  controls.addEventListener('change', schedule);
  const switchOrbit = () => {
    controls.enabled = !controls.enabled;
    canvas.classList.toggle('orbiting', controls.enabled);
    orbitButton.setAttribute('aria-pressed', String(controls.enabled));
    orbitButton.textContent = controls.enabled ? 'Done' : 'Orbit';
  };
  orbitButton.addEventListener('click', switchOrbit);
  schedule();
  return () => {
    if (queued) cancelAnimationFrame(queued);
    observer.disconnect();
    orbitButton.removeEventListener('click', switchOrbit);
    controls.dispose();
    disposeObject(model);
  };
}
