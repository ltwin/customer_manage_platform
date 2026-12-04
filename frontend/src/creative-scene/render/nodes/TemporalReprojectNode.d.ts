import { Camera, Node, RenderTarget, TempNode, Texture, TextureNode, UniformNode } from 'three/webgpu'

export type TemporalReprojectMode = 'diffuse' | 'specular'

export interface TemporalReprojectNodeOptions {
  mode?: TemporalReprojectMode | undefined
  hitPointReprojection?: boolean | undefined
  accumulate?: boolean | undefined
}

declare class TemporalReprojectNode extends TempNode<'vec4'> {
  readonly isTemporalReprojectNode: boolean

  beautyNode: Node<'vec4'>
  depthNode: TextureNode
  normalNode: TextureNode
  velocityNode: TextureNode
  camera: Camera

  mode: TemporalReprojectMode
  accumulate: boolean

  resolutionScale: number
  maxVelocityLength: number

  maxFrames: UniformNode<'float', number>
  hitPointReprojection: UniformNode<'bool', boolean>
  clampIntensity: UniformNode<'float', number>
  flickerSuppression: UniformNode<'float', number>

  constructor(
    beautyNode: Node<'vec4'>,
    depthNode: TextureNode,
    normalNode: TextureNode,
    velocityNode: TextureNode,
    camera: Camera,
    options?: TemporalReprojectNodeOptions,
  )

  getTextureNode(): TextureNode
  setSize(width: number, height: number): void
  resetHistory(): void
  setHistoryTexture(source: Texture | { getRenderTarget(): RenderTarget }): void
}

export default TemporalReprojectNode

export const temporalReproject: (
  beautyNode: Node<'vec4'>,
  depthNode: TextureNode,
  normalNode: TextureNode,
  velocityNode: TextureNode,
  camera: Camera,
  options?: TemporalReprojectNodeOptions,
) => TemporalReprojectNode
