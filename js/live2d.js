const libraries = [
  'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js',
  'https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js',
  'https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js'
];

let runtime;
export function loadLive2D() {
  runtime ??= (async () => {
    for (const src of libraries) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = () => reject(new Error('Live2D konnte nicht geladen werden: ' + src));
        document.head.append(script);
      });
    }
  })();
  return runtime;
}

const width = 1000;
const height = Math.round(width * 941 / 1672);
let room;

// Cubism shares shader resources across models, so both seats use one WebGL context.
export function mountLive2D(node, model) {
  room ??= createRoom(node.parentElement);
  const currentRoom = room;
  currentRoom.app.stage.addChild(model);

  return () => {
    currentRoom.app.stage.removeChild(model);
    model.destroy();
    if (currentRoom.app.stage.children.length === 0) {
      currentRoom.destroy();
      room = undefined;
    }
  };
}

function createRoom(layer) {
  function resolution() {
    const target = layer.getBoundingClientRect().width * (window.devicePixelRatio || 1) * 1.5;
    return Math.max(1, Math.min(3.84, Math.ceil(target / width * 4) / 4));
  }

  const app = new PIXI.Application({
    width, height, backgroundAlpha: 0, antialias: true, resolution: resolution()
  });
  app.view.classList.add('live2d-canvas');
  layer.prepend(app.view);

  function resize() {
    const next = resolution();
    if (app.renderer.resolution === next) return;
    app.renderer.resolution = next;
    app.renderer.resize(width, height);
  }

  const observer = new ResizeObserver(resize);
  observer.observe(layer);
  window.addEventListener('resize', resize);

  return {
    app,
    destroy() {
      observer.disconnect();
      window.removeEventListener('resize', resize);
      app.destroy(true);
    }
  };
}
