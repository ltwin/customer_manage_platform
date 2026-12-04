import { Camera, Node, RenderTarget, TempNode, TextureNode, UniformNode } from 'three/webgpu'

export type DenoiseMode = 'diffuse' | 'specular'

export type DenoiseAlphaSource = 'raylength' | 'ao' | 'none'

export interface RecurrentDenoiseNodeOptions {
  depth?: Node<'float'> | Node<'vec4'> | null | undefined
  normal?: Node<'vec3'> | Node<'vec4'> | null | undefined
  metalRoughness?: Node<'vec2'> | null | undefined
  diffuse?: Node<'vec4'> | null | undefined
  raw?: Node<'vec4'> | null | undefined
  mode?: DenoiseMode | undefined
  accumulate?: boolean | undefined
}

declare class RecurrentDenoiseNode extends TempNode<'vec4'> {
  readonly isRecurrentDenoiseNode: boolean
  camera: Camera
  mode: DenoiseMode
  accumulate: boolean
  resolutionScale: number

  textureNode: Node<'vec4'>
  depthNode: Node<'float'> | Node<'vec4'> | null
  normalNode: Node<'vec3'> | Node<'vec4'> | null
  rawNode: TextureNode | null
  roughnessMetalnessNode: Node<'vec2'> | null
  diffuseNode: Node<'vec4'> | null

  lumaPhi: UniformNode<'float', number>
  depthPhi: UniformNode<'float', number>
  normalPhi: UniformNode<'float', number>
  radius: UniformNode<'float', number>
  alphaPhi: UniformNode<'float', number>
  roughnessPhi: UniformNode<'float', number>
  diffusePhi: UniformNode<'float', number>
  adapt: UniformNode<'float', number>
  smoothDisocclusions: UniformNode<'bool', boolean>
  strength: UniformNode<'float', number>
  maxFrames: UniformNode<'float', number>
  alphaSource: DenoiseAlphaSource
  flickerSuppression: UniformNode<'float', number>
  adaptiveTrust: UniformNode<'float', number>

  constructor(inputTexture: Node<'vec4'>, camera: Camera, options?: RecurrentDenoiseNodeOptions)

  setSize(width: number, height: number): void
  getTextureNode(): TextureNode
  getRenderTarget(): RenderTarget
}

export default RecurrentDenoiseNode

export const recurrentDenoise: (
  inputTexture: Node<'vec4'>,
  camera: Camera,
  options?: RecurrentDenoiseNodeOptions,
) => RecurrentDenoiseNode
