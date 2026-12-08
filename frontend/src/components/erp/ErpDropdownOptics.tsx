'use client';

import React from 'react';

/** Warps the live backdrop at the bevel of a rounded glass overlay. */
export function ErpDropdownOptics() {
  const id = `sds-dropdown-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const svgRef = React.useRef<SVGSVGElement>(null);
  const [map, setMap] = React.useState<{ src: string; width: number; height: number }>();

  React.useEffect(() => {
    const surface = svgRef.current?.parentElement;
    if (!surface || !/Chrome\//.test(navigator.userAgent)) return;
    const transparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return;

    const refresh = () => {
      if (transparency.matches) {
        setMap(undefined);
        return;
      }
      const { offsetWidth: width, offsetHeight: height } = surface;
      if (!width || !height) return;
      const radius = Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, width / 2, height / 2);
      canvas.width = width;
      canvas.height = height;
      const image = context.createImageData(width, height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const dx = x + 0.5 - width / 2;
          const dy = y + 0.5 - height / 2;
          const qx = Math.abs(dx) - (width / 2 - radius);
          const qy = Math.abs(dy) - (height / 2 - radius);
          const ox = Math.max(0, qx);
          const oy = Math.max(0, qy);
          const distance = Math.hypot(ox, oy);
          const depth = radius - distance - Math.min(0, Math.max(qx, qy));
          const bevel = depth >= 0 && depth < 10 ? (1 - depth / 10) ** 2 : 0;
          const nx = distance ? ox / distance : Number(qx >= qy);
          const ny = distance ? oy / distance : Number(qy > qx);
          const index = (y * width + x) * 4;
          image.data[index] = 128 - Math.sign(dx) * nx * bevel * 115;
          image.data[index + 1] = 128 - Math.sign(dy) * ny * bevel * 115;
          image.data[index + 3] = 255;
        }
      }
      context.putImageData(image, 0, 0);
      setMap({ src: canvas.toDataURL(), width, height });
    };

    const observer = new ResizeObserver(refresh);
    observer.observe(surface);
    transparency.addEventListener('change', refresh);
    return () => {
      observer.disconnect();
      transparency.removeEventListener('change', refresh);
      surface.style.removeProperty('--erp-dropdown-refraction');
    };
  }, []);

  React.useEffect(() => {
    const surface = svgRef.current?.parentElement;
    if (map) surface?.style.setProperty('--erp-dropdown-refraction', `url("#${id}")`);
    else surface?.style.removeProperty('--erp-dropdown-refraction');
  }, [id, map]);

  return <svg ref={svgRef} aria-hidden="true" focusable="false" className="pointer-events-none absolute size-0">
    {map && <defs>
      <filter id={id} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feImage href={map.src} x={0} y={0} width={map.width} height={map.height} result="bevel" />
        <feDisplacementMap in="SourceGraphic" in2="bevel" scale={16} xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>}
  </svg>;
}
