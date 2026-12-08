'use client';

import { useEffect, useRef } from 'react';

type Color = [number, number, number];

function readColor(style: CSSStyleDeclaration, token: string): Color | null {
  const hex = style.getPropertyValue(token).trim();
  if (!/^#[\da-f]{6}$/i.test(hex)) return null;
  return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16)) as Color;
}

function shading(x: number, y: number, width: number, height: number) {
  const upper = Math.max(0, 1 - Math.hypot(x / (width * .66), (y - height * .05) / (height * .94)));
  const lower = .75 * Math.max(0, 1 - Math.hypot((x - width * .8) / (width * .52), (y - height) / (height * .76)));
  const fade = Math.max(0, Math.min(1, (height - y) / (height * .28)));
  return (upper + lower * (1 - upper)) * fade;
}

/** Refracts the landing header's own two-tone surface inside the action. */
export function ErpGlassLens() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const surface = canvas?.parentElement;
    const control = surface?.closest<HTMLElement>('.sds-glass-action');
    const field = control?.closest<HTMLElement>('[data-erp-glass-field]');
    const context = canvas?.getContext('2d');
    if (!canvas || !surface || !control || !field || !context) return;

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const transparencyPreference = window.matchMedia('(prefers-reduced-transparency: reduce)');
    let frame = 0;
    let strength = 1;
    let paint = (_strength: number) => {};

    const resize = () => {
      const lens = surface.getBoundingClientRect();
      const background = field.getBoundingClientRect();
      const style = getComputedStyle(field);
      const base = readColor(style, '--sds-glass-field-base');
      const tint = readColor(style, '--sds-glass-field-tint');
      const fill = readColor(style, '--sds-glass-action-fill');
      if (transparencyPreference.matches || !base || !tint || !fill || !lens.width || !background.width || !background.height) {
        delete control.dataset.erpRefracting;
        paint = () => {};
        return;
      }

      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      const width = Math.round(lens.width * scale);
      const height = Math.round(lens.height * scale);
      const left = lens.left - background.left;
      const top = lens.top - background.top;
      const radius = Math.min(lens.width / 2, lens.height / 2);
      const halfSegment = lens.width / 2 - radius;
      const transmission = Number(style.getPropertyValue('--sds-glass-transmission'));
      const pixels = context.createImageData(width, height);
      const { data } = pixels;
      canvas.width = width;
      canvas.height = height;

      // Round the bevel using the capsule's signed distance. Warp only the rim
      // and leave content above the lens, following shuding/liquid-glass and rdev/liquid-glass-react.
      paint = amount => {
        for (let row = 0; row < height; row += 1) {
          const dy = (row + .5) / scale - lens.height / 2;
          for (let col = 0; col < width; col += 1) {
            const dx = (col + .5) / scale - lens.width / 2;
            const nx = Math.sign(dx) * Math.max(0, Math.abs(dx) - halfSegment);
            const distance = Math.hypot(nx, dy);
            const edge = radius - distance;
            const index = (row * width + col) * 4;
            if (edge < 0) continue;

            const rim = Math.max(0, 1 - edge / 14);
            const travel = 18 * rim * rim * (3 - 2 * rim) * amount / Math.max(distance, 1);
            const shade = shading(left + col / scale + nx * travel, top + row / scale + dy * travel, background.width, background.height);
            for (let channel = 0; channel < 3; channel += 1) {
              const sample = base[channel] + (tint[channel] - base[channel]) * shade;
              data[index + channel] = fill[channel] * (1 - transmission) + sample * transmission;
            }
            data[index + 3] = 255 * Math.min(1, edge * scale + .45);
          }
        }
        context.putImageData(pixels, 0, 0);
      };
      paint(strength);
      control.dataset.erpRefracting = 'true';
    };

    const animate = (target: number, release: boolean) => {
      cancelAnimationFrame(frame);
      if (motionPreference.matches || transparencyPreference.matches) {
        strength = 1;
        frame = 0;
        paint(strength);
        return;
      }
      const initial = strength;
      const start = performance.now();
      const duration = release ? 330 : 100;
      const step = (now: number) => {
        const progress = Math.min(1, (now - start) / duration);
        const ease = release ? 1 - Math.exp(-7 * progress) * Math.cos(9 * progress) : 1 - (1 - progress) ** 3;
        strength = progress === 1 ? target : initial + (target - initial) * ease;
        paint(strength);
        frame = progress < 1 ? requestAnimationFrame(step) : 0;
      };
      frame = requestAnimationFrame(step);
    };

    const moveHighlight = (event: PointerEvent) => {
      if (motionPreference.matches || transparencyPreference.matches) return;
      const rect = surface.getBoundingClientRect();
      surface.style.setProperty('--erp-glass-light-x', `${event.clientX - rect.left}px`);
      surface.style.setProperty('--erp-glass-light-y', `${event.clientY - rect.top}px`);
    };
    const press = (event: PointerEvent) => {
      if (event.button !== 0) return;
      moveHighlight(event);
      animate(.62, false);
    };
    const release = () => {
      if (strength !== 1 || frame) animate(1, true);
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !event.repeat) animate(.62, false);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === 'Enter') release();
    };
    const preferencesChanged = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      strength = 1;
      resize();
    };

    const releaseEvents = ['pointerup', 'pointercancel', 'pointerleave', 'blur'];
    const observer = new ResizeObserver(resize);
    const theme = new MutationObserver(resize);
    observer.observe(surface);
    observer.observe(field);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    motionPreference.addEventListener('change', preferencesChanged);
    transparencyPreference.addEventListener('change', preferencesChanged);
    control.addEventListener('pointermove', moveHighlight);
    control.addEventListener('pointerdown', press);
    control.addEventListener('keydown', keyDown);
    control.addEventListener('keyup', keyUp);
    releaseEvents.forEach(event => control.addEventListener(event, release));
    resize();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      theme.disconnect();
      motionPreference.removeEventListener('change', preferencesChanged);
      transparencyPreference.removeEventListener('change', preferencesChanged);
      control.removeEventListener('pointermove', moveHighlight);
      control.removeEventListener('pointerdown', press);
      control.removeEventListener('keydown', keyDown);
      control.removeEventListener('keyup', keyUp);
      releaseEvents.forEach(event => control.removeEventListener(event, release));
      delete control.dataset.erpRefracting;
    };
  }, []);

  return <canvas ref={canvasRef} className="sds-glass-action-lens" aria-hidden="true" />;
}
