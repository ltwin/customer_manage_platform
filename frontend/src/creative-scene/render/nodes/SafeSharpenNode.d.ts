import type { Node, TempNode, TextureNode } from 'three/webgpu';

export const DEFAULT_SHARPNESS: number;
export const RCAS_LIMIT: number;
export const DIV_EPS: number;
export const EMPTY_ALPHA_EPS: number;
export const SILHOUETTE_ALPHA_EPS: number;

export declare class SafeSharpenNode extends TempNode<'vec4'> {
  readonly isSharpenNode: true;
  readonly isSafeSharpenNode: true;

  textureNode: TextureNode;
  sharpness: Node<'float'>;
  denoise: Node<'bool'>;
  transparent: boolean;

  constructor(
    textureNode: TextureNode,
    sharpness?: Node<'float'> | number,
    denoise?: Node<'bool'> | boolean,
    transparent?: boolean,
  );

  setSize(width: number, height: number): void;
  getTextureNode(): TextureNode;
  dispose(): void;
}

export default SafeSharpenNode;

export const safeSharpen: (
  node: Node<'vec4'>,
  sharpness?: Node<'float'> | number,
  denoise?: Node<'bool'> | boolean,
  transparent?: boolean,
) => SafeSharpenNode;
