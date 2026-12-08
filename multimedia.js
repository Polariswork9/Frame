import { AmbientLight, AnimationMixer, Box3, DirectionalLight, FileLoader, Group, LoaderUtils, LoadingManager, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { USDLoader } from 'three/addons/loaders/USDLoader.js';

let renderer;
const material = () => new MeshStandardMaterial({ color: 0xb5c99d, metalness: .12, roughness: .62 });

async function loadModel(src, path, localAsset, extension) {
  const manager = new LoadingManager();
  const marker = 'frame-model-local:';
  const isLocal = /^([a-z]:[\\/]|\\\\)/i.test(path);
  if (isLocal) {
    const directory = path.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
    manager.setURLModifier(url => {
      if (!url.startsWith(marker)) return url;
      let relative = url.slice(marker.length).replaceAll('\\', '/');
      if (extension === 'gltf' || extension === 'glb') {
        relative = decodeURIComponent(relative.split(/[?#]/, 1)[0]);
      }
      const parts = directory.split('/');
      for (const part of relative.split('/')) {
        if (part === '..') parts.pop();
        else if (part && part !== '.') parts.push(part);
      }
      return localAsset(parts.join('/'));
    });
  }
  if (extension === 'glb' || extension === 'gltf') {
    const loader = new GLTFLoader(manager);
    if (isLocal) loader.setResourcePath(marker);
    return (await loader.loadAsync(src)).scene;
  }
  if (extension === 'obj') {
    const loader = new OBJLoader(manager);
    const files = new FileLoader(manager);
    const contents = await files.loadAsync(src);
    const base = isLocal ? marker : LoaderUtils.extractUrlBase(src);
    const materials = new MTLLoader(manager);
    const references = Array.from(contents.matchAll(/^[ \t]*mtllib[ \t]+([^\r\n]+)/gm), match => match[1].trim().replace(/^"|"$/g, '').replaceAll('\\', '/'));
    const libraries = await Promise.allSettled(references.map(async reference => {
      const url = /^https?:\/\//i.test(reference) ? reference : base + reference;
      const text = await files.loadAsync(url);
      return materials.parse(text, url.slice(0, url.lastIndexOf('/') + 1) || base);
    }));
    loader.setMaterials({
      create(name) {
        for (const library of libraries) {
          if (library.status === 'fulfilled' && Object.hasOwn(library.value.materialsInfo, name)) return library.value.create(name);
        }
        return undefined;
      },
    });
    return loader.parse(contents);
  }
  if (extension === 'fbx') {
    const loader = new FBXLoader(manager);
    if (isLocal) loader.setResourcePath(marker);
    const texturesReady = new Promise(resolve => { manager.onLoad = resolve; });
    // Track this parse even when FileLoader reuses another card's in-flight request.
    manager.itemStart(src);
    const model = await loader.loadAsync(src).finally(() => manager.itemEnd(src));
    await texturesReady;
    repairFbxMaterials(model);
    return model;
  }
  if (extension === '3mf') return new ThreeMFLoader(manager).loadAsync(src);
  if (extension === 'usdz') return new USDLoader(manager).loadAsync(src);
  const loader = extension === 'stl' ? new STLLoader(manager) : new PLYLoader(manager);
  const geometry = await loader.loadAsync(src);
  if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
  return new Mesh(geometry, material());
}

function repairFbxMaterials(model) {
  const materials = new Set();
  model.traverse(child => {
    for (const material of [child.material].flat()) {
      if (material) materials.add(material);
    }
  });
  for (const material of materials) {
    // A black FBX diffuse tint masks even a successfully loaded color map.
    if (material.map && material.color?.getHex() === 0) {
      material.color.set(material.map.image ? 0xffffff : 0xa0a0a0);
    }
    for (const [key, value] of Object.entries(material)) {
      if (value?.isTexture && !value.image) {
        material[key] = null;
        value.dispose();
      }
    }
  }
}

function disposeObject(object) {
  object.traverse(child => {
    child.geometry?.dispose();
    child.skeleton?.dispose();
    for (const material of [child.material].flat().filter(Boolean)) {
      for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
      material.dispose();
    }
  });
}

export async function mountModel(canvas, src, path, localAsset) {
  const extension = path.split('?')[0].split('.').pop().toLowerCase();
  const model = await loadModel(src, path, localAsset, extension);
  if (!canvas.isConnected) { disposeObject(model); return null; }
  const clip = extension === 'fbx' ? model.animations.find(clip => clip.duration > 0 && clip.tracks.length) : null;
  const mixer = clip ? new AnimationMixer(model) : null;
  if (mixer) {
    mixer.clipAction(clip).play();
    mixer.update(0);
    model.updateMatrixWorld(true);
    model.traverse(child => {
      if (child.isSkinnedMesh) child.frustumCulled = false;
    });
  }
  const bounds = new Box3().setFromObject(model);
  if (bounds.isEmpty()) { disposeObject(model); throw new Error('Model contains no visible geometry.'); }
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  const root = new Group();
  root.add(model);
  const scale = 2.8 / (Math.max(size.x, size.y, size.z) || 1);
  // Center the preview without changing transforms that animation tracks can write.
  root.position.copy(center).multiplyScalar(-scale);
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
  controls.minDistance = 2.6;
  controls.maxDistance = 26;
  controls.enabled = false;
  controls.update();
  const context = canvas.getContext('2d');
  renderer ||= new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });

  let queued = 0;
  let playing = false;
  let lastFrame;
  const schedule = () => {
    if (queued) return;
    queued = requestAnimationFrame(time => {
      queued = 0;
      if (!canvas.isConnected) return;
      if (playing) {
        const delta = Math.min((time - (lastFrame ?? time)) / 1000, 0.1);
        mixer.update(delta);
        lastFrame = time;
        schedule();
      }
      const width = Math.max(1, Math.min(canvas.clientWidth, 920));
      const height = Math.max(1, Math.min(canvas.clientHeight, 920));
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      if (renderer.domElement.width !== width || renderer.domElement.height !== height) {
        renderer.setSize(width, height, false);
      }
      renderer.render(scene, camera);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      } else {
        context.clearRect(0, 0, width, height);
      }
      context.drawImage(renderer.domElement, 0, 0);
    });
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(canvas);
  controls.addEventListener('change', schedule);
  schedule();
  return {
    setVisible: mixer && (visible => {
      playing = visible;
      if (playing) schedule();
      else lastFrame = undefined;
    }),
    setOrbit(enabled) {
      controls.enabled = enabled;
      canvas.classList.toggle('orbiting', enabled);
    },
    zoom(inward) {
      if (inward) controls.dollyIn(0.8);
      else controls.dollyOut(0.8);
    },
    dispose() {
      if (queued) cancelAnimationFrame(queued);
      observer.disconnect();
      controls.dispose();
      if (mixer) {
        mixer.stopAllAction();
        mixer.uncacheRoot(model);
      }
      disposeObject(model);
    },
  };
}
