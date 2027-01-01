import {loadLive2D, mountLive2D} from './live2d.js';

const modelUrl = new URL('../assets/mistral/Mistral.model3.json', import.meta.url);

export class MistralAvatar {
  constructor(node) {
    this.node = node;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.reset();
  }

  async load() {
    await loadLive2D();
    const model = await PIXI.live2d.Live2DModel.from(modelUrl.href, {
      autoInteract: false, idleMotionGroup: 'Disabled'
    });
    const seatCenter = 731;
    const seatBottom = 327;
    const modelHeight = 226;
    model.scale.set(modelHeight / model.height);
    model.position.set(seatCenter - model.width / 2, seatBottom - modelHeight);
    const core = model.internalModel.coreModel;
    model.internalModel.on('beforeModelUpdate', () => this.update(core));
    this.unmount = mountLive2D(this.node, model);
    this.node.dataset.live2d = 'ready';
  }

  destroy() {
    this.unmount?.();
  }

  phase(phase) {
    this.thinking = phase === 'thinking';
  }

  speaking(active) {
    this.isSpeaking = active;
    if (!active) {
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
  }

  playback(id, active, approximate) {
    if (id !== 'mistral') return;
    this.approximateMouth = active && approximate;
    if (!active) this.mouthTarget = 0;
  }

  reset() {
    this.thinking = false;
    this.raised = false;
    this.vibeSpeaking = false;
    this.gaze = 0;
    this.speaking(false);
  }

  update(core) {
    const t = performance.now() / 1000;
    const animate = !this.reducedMotion.matches;
    const raised = this.raised && !this.isSpeaking;
    const thinking = this.thinking && !raised && !this.isSpeaking;
    const glance = animate && this.vibeSpeaking && !raised && !thinking && !this.isSpeaking;
    this.gaze += (Number(glance) - this.gaze) * 0.1;

    const fallback = this.approximateMouth && animate ? 0.16 + 0.24 * Math.abs(Math.sin(t * 11.5)) : 0;
    const target = this.isSpeaking ? Math.max(this.mouthTarget, fallback) : 0;
    this.mouthValue += (target - this.mouthValue) * 0.45;

    core.setParameterValueById('ToggleHandRaised', Number(raised));
    core.setParameterValueById('ToggleThinking', Number(thinking));
    core.setParameterValueById('ParamMouthOpenY', this.mouthValue);
    core.addParameterValueById('ParamMouthForm', 0.28 * this.gaze);
    core.addParameterValueById('ParamEyeBallX', 0.55 * this.gaze);
    core.addParameterValueById('ParamAngleX', 9 * this.gaze);
    const sway = animate ? Math.sin(t * (this.isSpeaking ? 2 : 0.9)) : 0;
    core.addParameterValueById('ParamAngleZ', 2 * sway);
  }
}
