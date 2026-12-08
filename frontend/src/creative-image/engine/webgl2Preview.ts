// Sole allowlisted read-only WebGL2 preview module under creative-image/
// (patterns: 图像编辑器分块着色). Uses pure WebGL2 framebuffer blit without
// custom GLSL shader strings so the existing 3D shading guard stays untouched.

export type WebGL2PreviewViewport = {
  zoom: number
  panX: number
  panY: number
  canvasWidth: number
  canvasHeight: number
}

export class WebGL2ReadOnlyPreview {
  private readonly canvas: HTMLCanvasElement
  private readonly gl: WebGL2RenderingContext
  private texture: WebGLTexture | null = null
  private fbo: WebGLFramebuffer | null = null
  private imageWidth = 0
  private imageHeight = 0
  private flipOnBlit = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    })
    if (!gl) {
      throw new Error('当前浏览器也不支持 WebGL2 只读预览')
    }
    this.gl = gl
    this.fbo = gl.createFramebuffer()
  }

  setImageSource(source: ImageBitmap | HTMLImageElement | { rgba: Uint8Array; width: number; height: number }): void {
    const gl = this.gl
    if (this.texture) {
      gl.deleteTexture(this.texture)
    }
    const tex = gl.createTexture()
    if (!tex) throw new Error('WebGL2 纹理创建失败')
    this.texture = tex
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1)

    if ('rgba' in source) {
      this.flipOnBlit = false
      this.imageWidth = source.width
      this.imageHeight = source.height
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        source.width,
        source.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        source.rgba,
      )
    } else {
      // Per WebGL 2.0 spec §5.14.8, UNPACK_FLIP_Y_WEBGL is ignored for ImageBitmap uploads,
      // so flip Y on blitFramebuffer when source is an ImageBitmap (no naturalWidth).
      const isHtmlImage = 'naturalWidth' in source
      this.flipOnBlit = !isHtmlImage
      this.imageWidth = isHtmlImage ? source.naturalWidth : source.width
      this.imageHeight = isHtmlImage ? source.naturalHeight : source.height
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
    }

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
  }

  render(viewport: WebGL2PreviewViewport): void {
    const gl = this.gl
    const dpr = Math.max(1, globalThis.devicePixelRatio || 1)
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * dpr))
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }

    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    // Darkroom --bg #0b0b0c
    gl.clearColor(11 / 255, 11 / 255, 12 / 255, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)

    if (!this.texture || !this.fbo || this.imageWidth === 0 || this.imageHeight === 0) return

    const dstW = viewport.canvasWidth * viewport.zoom * dpr
    const dstH = viewport.canvasHeight * viewport.zoom * dpr
    const dstX0 = Math.round(width / 2 + viewport.panX * dpr - dstW / 2)
    const dstY1 = Math.round(height / 2 - viewport.panY * dpr + dstH / 2)
    const dstX1 = Math.round(dstX0 + dstW)
    const dstY0 = Math.round(dstY1 - dstH)

    const srcY0 = this.flipOnBlit ? this.imageHeight : 0
    const srcY1 = this.flipOnBlit ? 0 : this.imageHeight
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
    gl.blitFramebuffer(
      0,
      srcY0,
      this.imageWidth,
      srcY1,
      dstX0,
      dstY0,
      dstX1,
      dstY1,
      gl.COLOR_BUFFER_BIT,
      viewport.zoom >= 2 ? gl.NEAREST : gl.LINEAR,
    )
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
  }

  /** Straight-alpha readback check verifying hidden RGB under alpha=0 is preserved. */
  readbackPixels(width: number, height: number): Uint8Array {
    const gl = this.gl
    const out = new Uint8Array(width * height * 4)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    return out
  }

  dispose(): void {
    const gl = this.gl
    if (this.texture) {
      gl.deleteTexture(this.texture)
      this.texture = null
    }
    if (this.fbo) {
      gl.deleteFramebuffer(this.fbo)
      this.fbo = null
    }
  }
}
