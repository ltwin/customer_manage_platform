// Premultiplied-safe, div-by-zero-safe RCAS post-processing node based on
// three@0.186.1 examples/jsm/tsl/display/SharpenNode.js (284 lines).
//
// Checked against three 0.186.1:
//   - examples/jsm/tsl/display/SharpenNode.js:
//     * lines 32-66   (constructor defaults: gentle sharpness = 1.8, denoise = true, added transparent flag)
//     * lines 174-185 (rcas 5-tap cross textureLoad: clamped in-bounds, kept unconditionally before any branch)
//     * line  199     (con = exp2(-sharpness) stops convention preserved, clamped to [0, 1])
//     * lines 211-212 (fixed hitMin/hitMax div-by-zero on pure black mx4 = 0 and pure white mn4 = 1)
//     * lines 226-234 (added transparent premultiplied sRGB guard: empty sky -> exact vec4(0),
//                      empty-sky silhouette -> bypass returning exact e, valid semi-transparent
//                      5-tap neighborhood -> safe unpremultiply, straight RCAS, clamp [0, 1], re-premultiply)
//     * lines 239-243 (material.fog = false + fragmentNode preserves alpha)

import { HalfFloatType, RenderTarget, Vector2, NodeMaterial, RendererUtils, QuadMesh, TempNode, NodeUpdateType } from 'three/webgpu';
import { Fn, float, vec2, vec3, vec4, ivec2, uv, floor, abs, max, min, clamp, exp2, nodeObject, passTexture, textureSize, textureLoad, convertToTexture, context } from 'three/tsl';

const _quadMesh = /*@__PURE__*/ new QuadMesh();
const _size = /*@__PURE__*/ new Vector2();

let _rendererState;

/** Default gentle RCAS sharpness in stops (`con = exp2(-1.8) ≈ 0.287`). */
export const DEFAULT_SHARPNESS = 1.8;

/** AMD FidelityFX RCAS maximum negative lobe magnitude (`0.25 - 1/16 = 0.1875`). */
export const RCAS_LIMIT = 0.25 - 1.0 / 16.0;

/** Denominator floor preventing NaN on pure black (`mx4 = 0`), pure white (`mn4 = 1`), and unpremultiply. */
export const DIV_EPS = 1e-5;

/** Alpha threshold at or below which a transparent-mode pixel is empty sky and returns exact `vec4(0)`. */
export const EMPTY_ALPHA_EPS = 1e-5;

/** 5-tap minimum alpha threshold at or below which a transparent-mode silhouette bypasses RCAS. */
export const SILHOUETTE_ALPHA_EPS = 1e-4;

/**
 * Post-processing node for Robust Contrast-Adaptive Sharpening (RCAS) with
 * pure-black/pure-white div-by-zero protection and premultiplied-alpha safety.
 *
 * Expects post-AgX premultiplied sRGB input (`0 <= rgb <= alpha`).
 *
 * @augments TempNode
 */
export class SafeSharpenNode extends TempNode {

	static get type() {

		return 'SafeSharpenNode';

	}

	/**
	 * Constructs a new SafeSharpenNode.
	 *
	 * @param {TextureNode} textureNode - Input post-tonemap sRGB texture node.
	 * @param {(number|Node<float>)} [sharpness=DEFAULT_SHARPNESS] - Sharpening stops (`con = exp2(-sharpness)`). 0 = max, ~1.6-2.0 = gentle.
	 * @param {(boolean|Node<bool>)} [denoise=true] - Whether to attenuate sharpening in noisy areas.
	 * @param {boolean} [transparent=false] - Enable premultiplied-sRGB transparent background safety guards.
	 */
	constructor( textureNode, sharpness = DEFAULT_SHARPNESS, denoise = true, transparent = false ) {

		super( 'vec4' );

		this.isSharpenNode = true;
		this.isSafeSharpenNode = true;

		this.textureNode = textureNode;
		this.sharpness = nodeObject( sharpness );
		this.denoise = nodeObject( denoise );
		this.transparent = Boolean( transparent );

		this._renderTarget = new RenderTarget( 1, 1, { depthBuffer: false, type: HalfFloatType } );
		this._renderTarget.texture.name = 'SafeSharpenNode.output';

		this._textureNode = passTexture( this, this._renderTarget.texture );
		this._material = null;

		this.updateBeforeType = NodeUpdateType.FRAME;

	}

	setSize( width, height ) {

		this._renderTarget.setSize( width, height );

	}

	updateBefore( frame ) {

		const { renderer } = frame;

		_rendererState = RendererUtils.resetRendererState( renderer, _rendererState );

		renderer.getDrawingBufferSize( _size );
		this.setSize( _size.x, _size.y );

		renderer.setRenderTarget( this._renderTarget );

		_quadMesh.material = this._material;
		_quadMesh.name = 'SafeSharpen [ RCAS ]';
		_quadMesh.render( renderer );

		RendererUtils.restoreRendererState( renderer, _rendererState );

	}

	getTextureNode() {

		return this._textureNode;

	}

	setup( builder ) {

		const textureNode = this.textureNode;

		// Build internal RCAS material once so a second NodeBuilder (e.g. scratch -> canvas
		// promotion on first viewport frame) never bumps material.version and retriggers compilation.
		if ( this._material === null ) {

			const inputTex = textureNode.value;

			const rcas = Fn( () => {

				const targetUV = uv();
				// Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() so WebGL2 GLSL ES 3.00
				// (where textureSize() returns ivec2) never emits an invalid `uvec2 = textureSize(...)`.
				const texSizeI = ivec2( textureSize( textureLoad( inputTex ) ) ).toConst();
				const texSizeF = vec2( texSizeI ).toConst();
				const maxCoord = texSizeI.sub( ivec2( 1 ) ).max( ivec2( 0 ) ).toConst();

				const p = clamp( ivec2( floor( targetUV.mul( texSizeF ) ) ), ivec2( 0 ), maxCoord ).toConst();
				const loadTap = ( dx, dy ) => textureLoad( inputTex, clamp( p.add( ivec2( dx, dy ) ), ivec2( 0 ), maxCoord ) ).toConst();

				// All 5 textureLoad taps execute unconditionally BEFORE any branch (zero divergent derivatives).
				const e = loadTap( 0, 0 );
				const b = loadTap( 0, - 1 );
				const d = loadTap( - 1, 0 );
				const f = loadTap( 1, 0 );
				const h = loadTap( 0, 1 );

				const toStraightRGB = ( s ) => s.rgb.div( max( s.a, float( DIV_EPS ) ) ).clamp( 0.0, 1.0 ).toConst();

				const cE = this.transparent ? toStraightRGB( e ) : e.rgb.toConst();
				const cB = this.transparent ? toStraightRGB( b ) : b.rgb.toConst();
				const cD = this.transparent ? toStraightRGB( d ) : d.rgb.toConst();
				const cF = this.transparent ? toStraightRGB( f ) : f.rgb.toConst();
				const cH = this.transparent ? toStraightRGB( h ) : h.rgb.toConst();

				// Approximate luminance (luma times 2).
				const luma = ( s ) => s.g.add( s.b.add( s.r ).mul( 0.5 ) );

				const bL = luma( cB ).toConst();
				const dL = luma( cD ).toConst();
				const eL = luma( cE ).toConst();
				const fL = luma( cF ).toConst();
				const hL = luma( cH ).toConst();

				// Sharpening amount in stops (upstream SharpenNode.js:199: con = exp2(-sharpness)).
				const con = exp2( this.sharpness.negate() ).clamp( 0.0, 1.0 ).toConst();

				// Min and max of cross ring.
				const mn4 = min( min( cB, cD ), min( cF, cH ) ).toConst();
				const mx4 = max( max( cB, cD ), max( cF, cH ) ).toConst();

				// Adaptive lobe weight with div-by-zero guards on pure black (mx4 = 0) and pure white (mn4 = 1).
				// Fixes upstream SharpenNode.js:211-212.
				const rcasLimit = float( RCAS_LIMIT ).toConst();
				const hitMin = min( mn4, cE ).div( max( mx4.mul( 4.0 ), vec3( DIV_EPS ) ) ).toConst();
				const hitMax = vec3( 1.0 ).sub( max( mx4, cE ) ).div( min( mn4.mul( 4.0 ).sub( 4.0 ), vec3( - DIV_EPS ) ) ).toConst();
				const lobeRGB = max( hitMin.negate(), hitMax ).toConst();

				const lobe = max(
					rcasLimit.negate(),
					min( max( lobeRGB.r, max( lobeRGB.g, lobeRGB.b ) ), float( 0.0 ) )
				).mul( con ).toConst();

				// Noise attenuation (upstream SharpenNode.js:222-226).
				const nz = bL.add( dL ).add( fL ).add( hL ).mul( 0.25 ).sub( eL ).toConst();
				const nzRange = max( max( bL, dL ), max( eL, max( fL, hL ) ) ).sub( min( min( bL, dL ), min( eL, min( fL, hL ) ) ) ).toConst();
				const nzFactor = float( 1.0 ).sub( abs( nz ).div( max( nzRange, float( 1.0 / 65536.0 ) ) ).saturate().mul( 0.5 ) ).toConst();

				const denoisedLobe = lobe.mul( nzFactor ).toConst();
				const effectiveLobe = this.denoise.equal( true ).select( denoisedLobe, lobe ).toConst();

				// Resolve: weighted blend of cross neighbors and center.
				const straightOut = cB.add( cD ).add( cF ).add( cH ).mul( effectiveLobe ).add( cE )
					.div( effectiveLobe.mul( 4.0 ).add( 1.0 ) ).toConst();

				if ( this.transparent ) {

					const minAlpha = min( e.a, min( min( b.a, d.a ), min( f.a, h.a ) ) ).toConst();
					const alpha = e.a.clamp( 0.0, 1.0 ).toConst();
					const premulOut = vec4( straightOut.clamp( 0.0, 1.0 ).mul( alpha ), alpha ).toConst();
					const safeOut = minAlpha.lessThanEqual( SILHOUETTE_ALPHA_EPS ).select( e, premulOut ).toConst();
					return e.a.lessThanEqual( EMPTY_ALPHA_EPS ).select( vec4( 0.0 ), safeOut );

				}

				return vec4( straightOut, e.a );

			} );

			const material = this._material = new NodeMaterial();
			material.fog = false;
			material.contextNode = context( builder.getSharedContext() );
			material.fragmentNode = rcas();
			material.name = 'SafeSharpen_RCAS';
			material.needsUpdate = true;

		}

		const properties = builder.getNodeProperties( this );
		properties.textureNode = textureNode;

		return this._textureNode;

	}

	dispose() {

		super.dispose();

		this._renderTarget.dispose();

		if ( this._material !== null ) {

			if ( _quadMesh.material === this._material ) {

				_quadMesh.material = null;

			}

			this._material.dispose();
			this._material = null;

		}

	}

}

export default SafeSharpenNode;

/**
 * TSL helper for creating a SafeSharpenNode for post-tonemap RCAS sharpening.
 *
 * @param {Node<vec4>} node - Input post-tonemap sRGB color node.
 * @param {(number|Node<float>)} [sharpness=DEFAULT_SHARPNESS] - Sharpening stops (`con = exp2(-sharpness)`).
 * @param {(boolean|Node<bool>)} [denoise=true] - Attenuate sharpening in noisy areas.
 * @param {boolean} [transparent=false] - Enable premultiplied transparent background protection.
 * @returns {SafeSharpenNode}
 */
export const safeSharpen = ( node, sharpness = DEFAULT_SHARPNESS, denoise = true, transparent = false ) =>
	new SafeSharpenNode( convertToTexture( node ), sharpness, denoise, transparent );
