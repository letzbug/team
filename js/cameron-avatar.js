const libraries = [
  'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js',
  'https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js',
  'https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js'
];

const modelUrl = new URL('../assets/cameron/Cameron Vtuber.model3.json', import.meta.url);
const coffeeParameters = [
  'ParamCoffeeX1', 'ParamCoffeeX2', 'ParamHandToCup', 'ParamCupToMouth', 'ParamCoffeeSip'
];
const width = 1000;
const height = Math.round(width * 941 / 1672);
const maxRenderWidth = 3840;

function renderResolution(screenWidth) {
  const idealWidth = screenWidth * (window.devicePixelRatio || 1) * 1.5;
  const resolution = Math.ceil(idealWidth / width * 4) / 4;
  return Math.max(1, Math.min(maxRenderWidth / width, resolution));
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Live2D konnte nicht geladen werden: ' + src));
    document.head.append(script);
  });
}

export class CameronAvatar {
  constructor(node, coffeeEnabled) {
    this.node = node;
    this.coffeeEnabled = coffeeEnabled;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.reset();
  }

  async load() {
    for (const src of libraries) await loadScript(src);
    const response = await fetch(modelUrl);
    if (!response.ok) throw new Error('Camerons Modelldatei fehlt.');
    const settings = await response.json();
    settings.url = modelUrl.href;
    settings.FileReferences.Motions = {Coffee: [
      {File: 'Scene1.motion3.json', FadeInTime: 0, FadeOutTime: 0}
    ]};

    const model = await PIXI.live2d.Live2DModel.from(settings, {
      autoInteract: false, idleMotionGroup: 'Disabled'
    });
    await model.internalModel.motionManager.loadMotion('Coffee', 0);
    this.model = model;
    this.app = new PIXI.Application({
      width, height, backgroundAlpha: 0, antialias: true,
      resolution: renderResolution(this.node.getBoundingClientRect().width)
    });
    const scale = 275 / model.height;
    model.scale.set(scale, scale * 0.87);
    model.position.set(505 - model.width * 0.5, 105);
    this.app.stage.addChild(model);
    model.internalModel.on('beforeModelUpdate', () => this.update(model.internalModel.coreModel));
    this.node.append(this.app.view);
    this.resize = () => {
      const renderer = this.app.renderer;
      const resolution = renderResolution(this.node.getBoundingClientRect().width);
      if (renderer.resolution === resolution) return;
      renderer.resolution = resolution;
      renderer.resize(width, height);
    };
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(this.node);
    window.addEventListener('resize', this.resize);
    this.node.dataset.live2d = 'ready';
  }

  destroy() {
    this.resizeObserver?.disconnect();
    if (this.resize) window.removeEventListener('resize', this.resize);
    this.stopCoffee();
    this.app?.destroy(true, {children: true});
  }

  phase(phase) {
    this.thinking = phase === 'thinking' || phase === 'researching';
    if (phase === 'paused' || phase === 'complete') this.stopCoffee();
  }

  speaking(active) {
    this.isSpeaking = active;
    if (active) this.stopCoffee();
    else {
      this.mouthTarget = 0;
      this.mouthValue = 0;
      this.approximateMouth = false;
    }
  }

  mouth(value) {
    this.mouthTarget = value;
  }

  hand(active) {
    this.raised = active;
    if (active) this.stopCoffee();
  }

  gesture(gesture) {
    if (gesture === 'coffee') this.coffeeRequested = true;
  }

  playback(id, active, approximate) {
    if (id === 'cameron') {
      this.approximateMouth = active && approximate;
      if (!active) this.mouthTarget = 0;
      return;
    }
    if (active && (++this.otherTurns >= 2 || this.coffeeRequested)) void this.sip();
  }

  async sip() {
    if (!this.model || this.coffeeUsed || this.isSpeaking || this.raised ||
        !this.coffeeEnabled() || this.reducedMotion.matches) return;
    this.coffeeUsed = true;
    this.drinking = true;
    const generation = ++this.coffeeGeneration;
    try {
      const started = await this.model.motion('Coffee', 0, 3);
      if (generation !== this.coffeeGeneration) {
        if (!this.drinking) this.clearCoffeeMotion();
        return;
      }
      if (!started) {
        this.stopCoffee();
        return;
      }
      this.model.internalModel.motionManager.once('motionFinish', () => {
        if (generation === this.coffeeGeneration) this.stopCoffee();
      });
    } catch (error) {
      this.stopCoffee();
      console.warn('Camerons Kaffeeanimation konnte nicht starten.', error);
    }
  }

  stopCoffee() {
    if (!this.drinking) return;
    this.drinking = false;
    this.coffeeGeneration++;
    this.clearCoffeeMotion();
  }

  clearCoffeeMotion() {
    this.model?.internalModel.motionManager.stopAllMotions();
    const core = this.model?.internalModel.coreModel;
    if (core) {
      core.loadParameters();
      for (const id of coffeeParameters) core.setParameterValueById(id, 0);
      core.saveParameters();
    }
  }

  reset() {
    this.stopCoffee();
    this.coffeeGeneration = (this.coffeeGeneration ?? 0) + 1;
    this.coffeeUsed = false;
    this.coffeeRequested = false;
    this.otherTurns = 0;
    this.thinking = false;
    this.isSpeaking = false;
    this.raised = false;
    this.mouthTarget = 0;
    this.mouthValue = 0;
    this.approximateMouth = false;
  }

  update(core) {
    const thinking = this.thinking && !this.raised && !this.isSpeaking && !this.drinking;
    core.setParameterValueById('ParamHandRaisedToggle', Number(this.raised && !this.isSpeaking));
    core.setParameterValueById('ParamHandThinkingToggle', Number(thinking));
    const fallback = this.approximateMouth && !this.reducedMotion.matches
      ? 0.16 + 0.24 * Math.abs(Math.sin(performance.now() / 87))
      : 0;
    const target = this.isSpeaking ? Math.max(this.mouthTarget, fallback) : 0;
    this.mouthValue += (target - this.mouthValue) * 0.45;
    if (!this.drinking) core.setParameterValueById('ParamMouthOpenY', this.mouthValue);
  }
}
