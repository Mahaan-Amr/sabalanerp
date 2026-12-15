'use client';

import React from 'react';

type PresentationScope = 'default' | 'workspace';

const ErpPresentationContext = React.createContext<PresentationScope>('default');
const ErpDropdownMaterialContext = React.createContext(false);
const ErpGlassMaterialContext = React.createContext(false);
const ErpWarningPaletteContext = React.createContext(false);

export function ErpGlassDropdowns({ children }: React.PropsWithChildren) {
  return <ErpDropdownMaterialContext.Provider value>{children}</ErpDropdownMaterialContext.Provider>;
}

export function useErpGlassDropdowns() {
  return React.useContext(ErpDropdownMaterialContext);
}

/** Carries workspace presentation through body-mounted overlays without changing behavior. */
export function ErpPresentationProvider({ scope, complementWarnings, glassMaterial, glassDropdowns, children }: React.PropsWithChildren<{
  scope: PresentationScope;
  complementWarnings?: boolean;
  glassMaterial?: boolean;
  glassDropdowns?: boolean;
}>) {
  const inheritedPalette = React.useContext(ErpWarningPaletteContext);
  const inheritedGlass = useErpGlassMaterial();
  const inheritedDropdowns = useErpGlassDropdowns();
  return <ErpPresentationContext.Provider value={scope}>
    <ErpDropdownMaterialContext.Provider value={glassDropdowns ?? inheritedDropdowns}>
      <ErpGlassMaterialContext.Provider value={glassMaterial ?? inheritedGlass}>
        <ErpWarningPaletteContext.Provider value={complementWarnings ?? inheritedPalette}>
          {children}
        </ErpWarningPaletteContext.Provider>
      </ErpGlassMaterialContext.Provider>
    </ErpDropdownMaterialContext.Provider>
  </ErpPresentationContext.Provider>;
}

export function useErpComplementWarnings() {
  return React.useContext(ErpWarningPaletteContext);
}
export function useErpPresentationScope() {
  return React.useContext(ErpPresentationContext);
}

export function useErpGlassMaterial() {
  return React.useContext(ErpGlassMaterialContext);
}
