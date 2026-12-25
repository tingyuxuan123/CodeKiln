export interface PsRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PsRgbColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface PsGradientStop {
  color: PsRgbColor;
  position: number; // 0..1
}

export interface PsGradientFill {
  type: 'linear' | 'radial' | 'other';
  angle: number; // Photoshop degrees (0 = right, 90 = up, -90 = down)
  reverse?: boolean;
  stops: PsGradientStop[];
  opacity?: number;
}

export interface PsStrokeSpec {
  width: number;
  color: PsRgbColor;
  dashed?: boolean;
  opacity?: number;
}

export interface PsShadowSpec {
  inset: boolean;
  enabled: boolean;
  angle: number; // Photoshop light angle
  distance: number;
  blur: number;
  spread?: number;
  color: PsRgbColor;
  opacity: number; // 0..1
  blendMode?: string;
}

export interface PsTextStyleInfo {
  text: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  color?: PsRgbColor;
  align?: 'left' | 'center' | 'right' | 'justify';
  lineHeight?: number;
  letterSpacing?: number;
}

export type PsLayerKind = 'text' | 'shape' | 'pixel' | 'smartObject' | 'group' | 'adjustment';

export interface RawPsLayerNode {
  id: number;
  name: string;
  kind: PsLayerKind;
  visible: boolean;
  opacity: number; // 0..1
  fillOpacity?: number; // 0..1
  blendMode: string;
  bounds: PsRect;
  clipping?: boolean;
  hasVectorMask?: boolean;
  hasUserMask?: boolean;
  shapeType?: 'rect' | 'roundedRect' | 'ellipse' | 'path';
  radii?: [number, number, number, number];
  fillColor?: PsRgbColor;
  gradientFill?: PsGradientFill;
  stroke?: PsStrokeSpec;
  shadows?: PsShadowSpec[];
  hasUnsupportedEffects?: boolean; // colorOverlay, gradientOverlay, patternOverlay, bevel, glow
  text?: PsTextStyleInfo;
  children?: RawPsLayerNode[];
}

export interface RawPsArtboard {
  id: number;
  slug: string;
  title: string;
  bounds: PsRect;
  layers: RawPsLayerNode[];
}

export interface PlannedAssetExport {
  exportId: string;
  layerIds: number[];
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  kind: 'icon' | 'illustration' | 'photo' | 'decoration';
}

export interface ClassifiedBoard {
  slug: string;
  title: string;
  width: number;
  height: number;
  x: number;
  y: number;
  hiddenTextLayerIds: number[];
  texts: Array<{
    id: string;
    name: string;
    text: string;
    x: number;
    y: number;
    w: number;
    h: number;
    fontSize?: number;
    fontFamily?: string;
    fontWeight?: number;
    color?: string;
    align?: 'left' | 'center' | 'right' | 'justify';
    lineHeight?: number;
    letterSpacing?: number;
    opacity?: number;
  }>;
  boxes: Array<{
    id: string;
    name: string;
    x: number;
    y: number;
    w: number;
    h: number;
    fill?: string;
    gradient?: string;
    border?: string;
    radii?: [number, number, number, number];
    shadow?: string;
    opacity?: number;
  }>;
  plannedAssets: PlannedAssetExport[];
}
