import type { Camera } from 'three';
import type { Node, TextureNode } from 'three/webgpu';
import TRAANode from 'three/addons/tsl/display/TRAANode.js';

export const rgbToYCoCg: (rgb: Node<'vec3'>) => Node<'vec3'>;
export const yCoCgToRGB: (ycocg: Node<'vec3'>) => Node<'vec3'>;
export const clipAABB3D: (historyColor: Node<'vec3'>, minColor: Node<'vec3'>, maxColor: Node<'vec3'>) => Node<'vec3'>;
export const sampleHistoryCatmullRom: (historyNode: TextureNode, historyUV: Node<'vec2'>, texSize: Node) => Node<'vec4'>;

export class SharpTRAANode extends TRAANode {
  readonly isSharpTRAANode: true;
  transparent: boolean;

  constructor(
    beautyNode: TextureNode,
    depthNode: TextureNode,
    velocityNode: TextureNode,
    camera: Camera,
    transparent?: boolean,
  );

  resetHistory(): void;
}

export default SharpTRAANode;

export const sharpTRAA: (
  beautyNode: Node,
  depthNode: TextureNode,
  velocityNode: TextureNode,
  camera: Camera,
  transparent?: boolean,
) => SharpTRAANode;
