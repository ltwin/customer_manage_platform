// Sharper TRAA variant (Option B viewport AA) subclassing three@0.186.1
// examples/jsm/tsl/display/TRAANode.js.
//
// Checked against three 0.186.1:
//   - examples/jsm/tsl/display/TRAANode.js:
//     * lines 347-436 (updateBefore: inherited via super.updateBefore, gated with explicit history reset uniform)
//     * lines 444-607 (setup: overridden locally to upgrade history sampling & variance clipping,
//                      using fragmentNode + fog = false to preserve alpha)
//     * lines 613-622 (dispose: inherited; _previousDepthNode initial placeholder remains compatible
//                      with realtimeGI.ts disposal registration)
//   - examples/jsm/tsl/utils/TAAUtils.js:
//     * lines 52-151 (flickerReduction, sampleCurrentDepth, samplePreviousDepth)
//
// Upgrades over upstream TRAANode:
//   1. History sampling uses signed normalized 5-tap Catmull-Rom (negative lobe weights are
//      preserved rather than clamped to 0 per-tap; DC gain normalized by wSum; anti-ringing
//      enforced by intersecting variance AABB with the exact 3x3 neighborhood [boxMin, boxMax]).
//   2. Opaque mode runs variance clipping in Karis-tonemapped YCoCg space with gentler static
//      high-frequency specular edge handling; transparent mode runs 4D premultiplied clipAABB4D
//      (shared with TransparentTRAANode.js), guaranteeing exact vec4(0) on empty transparent sky.
//   3. Exposes explicit resetHistory() for discrete invalidation (camera cut, seek, edit, resize).

import { Vector2, FloatType } from 'three/webgpu';
import { Fn, If, clamp, context, convertToTexture, float, floor, ivec2, logarithmicDepthToViewZ, max, min, mix, struct, texture, uniform, uv, vec2, vec3, vec4, velocity, viewZToPerspectiveDepth, OnBeforeRenderPipeline, OnAfterRenderPipeline } from 'three/tsl';
import TRAANode from 'three/addons/tsl/display/TRAANode.js';
import { flickerReduction, samplePreviousDepth } from 'three/addons/tsl/utils/TAAUtils.js';
import { clipAABB4D } from './TransparentTRAANode.js';

const _size = /*@__PURE__*/ new Vector2();

const currentDepthStruct = struct( {
	closestDepth: 'float',
	closestPositionTexel: 'ivec2',
	farthestDepth: 'float'
} );

const logarithmicToPerspectiveDepth = ( depth, cameraNearFar ) => {

	const { x: near, y: far } = cameraNearFar;
	const viewZ = logarithmicDepthToViewZ( depth, near, far );
	return viewZToPerspectiveDepth( viewZ, near, far );

};

/**
 * Clamped 3x3 current-depth neighborhood gather (replaces unclamped TAAUtils.sampleCurrentDepth):
 * clamps every texel load inside `[0, depthSize - 1]` so 1px viewport edges never load OOB 0,
 * preserves reversed/logarithmic depth conversion, and returns an `ivec2` `closestPositionTexel`
 * for discrete `velocityNode.load(...)`.
 */
const sampleCurrentDepth = Fn( ( [ depthNode, positionTexel, cameraNearFar ], builder ) => {

	// Cast TextureSizeNode (uvec2 in TSL) to ivec2 before .toConst() for WebGL2 GLSL ES 3.00 safety.
	const maxCoord = ivec2( depthNode.size() ).sub( ivec2( 1 ) ).max( ivec2( 0 ) ).toConst();
	const centerTexel = clamp( ivec2( floor( positionTexel ) ), ivec2( 0 ), maxCoord ).toConst();

	const closestDepth = float( 2 ).toVar();
	const closestPositionTexel = centerTexel.toVar();
	const farthestDepth = float( - 1 ).toVar();

	for ( let x = - 1; x <= 1; ++ x ) {

		for ( let y = - 1; y <= 1; ++ y ) {

			const neighbor = clamp( centerTexel.add( ivec2( x, y ) ), ivec2( 0 ), maxCoord ).toConst();
			let depth = depthNode.load( neighbor ).r;
			if ( builder.renderer.reversedDepthBuffer ) depth = depth.oneMinus();
			if ( builder.renderer.logarithmicDepthBuffer ) depth = logarithmicToPerspectiveDepth( depth, cameraNearFar );
			depth = depth.toVar();

			If( depth.lessThan( closestDepth ), () => {

				closestDepth.assign( depth );
				closestPositionTexel.assign( neighbor );

			} );

			If( depth.greaterThan( farthestDepth ), () => {

				farthestDepth.assign( depth );

			} );

		}

	}

	return currentDepthStruct( closestDepth, closestPositionTexel, farthestDepth );

} );

/** Converts linear RGB to YCoCg (exact linear transform). */
export const rgbToYCoCg = Fn( ( [ rgb ] ) => {

	const co = rgb.r.sub( rgb.b ).mul( 0.5 ).toConst();
	const t = rgb.b.add( co ).toConst();
	const cg = rgb.g.sub( t ).mul( 0.5 ).toConst();
	const y = t.add( cg ).toConst();
	return vec3( y, co, cg );

} ).setLayout( {
	name: 'rgbToYCoCg',
	type: 'vec3',
	inputs: [
		{ name: 'rgb', type: 'vec3' }
	]
} );

/** Converts YCoCg back to linear RGB (exact inverse of rgbToYCoCg). */
export const yCoCgToRGB = Fn( ( [ ycocg ] ) => {

	const t = ycocg.x.sub( ycocg.z ).toConst();
	const g = ycocg.x.add( ycocg.z ).toConst();
	const b = t.sub( ycocg.y ).toConst();
	const r = t.add( ycocg.y ).toConst();
	return vec3( r, g, b );

} ).setLayout( {
	name: 'yCoCgToRGB',
	type: 'vec3',
	inputs: [
		{ name: 'ycocg', type: 'vec3' }
	]
} );

/**
 * Three-dimensional AABB ray clip in YCoCg space (handles signed Co/Cg cleanly)
 * with final strict clamp to [minColor, maxColor].
 */
export const clipAABB3D = Fn( ( [ historyColor, minColor, maxColor ] ) => {

	const pClip = maxColor.add( minColor ).mul( 0.5 ).toConst();
	const eClip = maxColor.sub( minColor ).mul( 0.5 ).add( 1e-7 ).toConst();
	const vClip = historyColor.sub( pClip ).toConst();
	const absUnit = vClip.div( eClip ).abs().toConst();
	const maxUnit = max( absUnit.x, max( absUnit.y, absUnit.z ) ).toConst();
	const clipped = maxUnit.greaterThan( 1.0 ).select(
		pClip.add( vClip.div( maxUnit ) ),
		historyColor
	);
	return clamp( clipped, minColor, maxColor );

} ).setLayout( {
	name: 'clipAABB3D',
	type: 'vec3',
	inputs: [
		{ name: 'historyColor', type: 'vec3' },
		{ name: 'minColor', type: 'vec3' },
		{ name: 'maxColor', type: 'vec3' }
	]
} );

/**
 * Signed normalized 5-tap Catmull-Rom history sampler (Jimenez / Filmic SMAA / Unreal TAA).
 *
 * Keeps negative side-lobe weights intact (no per-tap clamping to 0) and divides by the
 * signed weight sum `wSum` (always in [63/64, 1.0]) to conserve exact DC energy.
 * Anti-ringing is applied afterwards by clipping the reconstructed result against the
 * 3x3 current-frame neighborhood.
 */
export const sampleHistoryCatmullRom = Fn( ( [ historyNode, historyUV, texSize ] ) => {

	const texSizeF = vec2( texSize ).toConst();
	const invTexSize = vec2( 1.0 ).div( texSizeF ).toConst();
	const halfTexel = invTexSize.mul( 0.5 ).toConst();
	const maxUV = vec2( 1.0 ).sub( halfTexel ).toConst();

	const samplePos = historyUV.mul( texSizeF ).toConst();
	const texPos1 = floor( samplePos.sub( 0.5 ) ).add( 0.5 ).toConst();
	const f = samplePos.sub( texPos1 ).toConst();

	const f2 = f.mul( f ).toConst();
	const f3 = f2.mul( f ).toConst();

	// 1D Catmull-Rom weights: w0, w3 are negative for f in (0, 1) and must remain signed.
	const w0 = f.mul( - 0.5 ).add( f2 ).sub( f3.mul( 0.5 ) ).toConst();
	const w1 = vec2( 1.0 ).sub( f2.mul( 2.5 ) ).add( f3.mul( 1.5 ) ).toConst();
	const w2 = f.mul( 0.5 ).add( f2.mul( 2.0 ) ).sub( f3.mul( 1.5 ) ).toConst();
	const w3 = f2.mul( - 0.5 ).add( f3.mul( 0.5 ) ).toConst();

	// Merge the two positive center taps (w1 + w2 >= 1.0) into one bilinear fetch.
	const w12 = w1.add( w2 ).toConst();
	const offset12 = w2.div( w12 ).toConst();

	const texPos0 = clamp( texPos1.sub( 1.0 ).mul( invTexSize ), halfTexel, maxUV ).toConst();
	const texPos3 = clamp( texPos1.add( 2.0 ).mul( invTexSize ), halfTexel, maxUV ).toConst();
	const texPos12 = clamp( texPos1.add( offset12 ).mul( invTexSize ), halfTexel, maxUV ).toConst();

	// Signed 5-tap cross weights (4 outer corners omitted); wSum in [63/64, 1.0].
	const wt = w12.x.mul( w0.y ).toConst();
	const wl = w0.x.mul( w12.y ).toConst();
	const wc = w12.x.mul( w12.y ).toConst();
	const wr = w3.x.mul( w12.y ).toConst();
	const wb = w12.x.mul( w3.y ).toConst();
	const wSum = wt.add( wl ).add( wc ).add( wr ).add( wb ).toConst();

	// Explicit level(0) avoids implicit derivatives on the single-mip history buffer.
	const sTop = historyNode.sample( vec2( texPos12.x, texPos0.y ) ).level( 0 ).toConst();
	const sLeft = historyNode.sample( vec2( texPos0.x, texPos12.y ) ).level( 0 ).toConst();
	const sCenter = historyNode.sample( vec2( texPos12.x, texPos12.y ) ).level( 0 ).toConst();
	const sRight = historyNode.sample( vec2( texPos3.x, texPos12.y ) ).level( 0 ).toConst();
	const sBottom = historyNode.sample( vec2( texPos12.x, texPos3.y ) ).level( 0 ).toConst();

	return sTop.mul( wt )
		.add( sLeft.mul( wl ) )
		.add( sCenter.mul( wc ) )
		.add( sRight.mul( wr ) )
		.add( sBottom.mul( wb ) )
		.div( wSum );

} );

export class SharpTRAANode extends TRAANode {

	static get type() {

		return 'SharpTRAANode';

	}

	/**
	 * Constructs a new SharpTRAANode.
	 *
	 * @param {TextureNode} beautyNode - Input color texture node.
	 * @param {TextureNode} depthNode - Current scene depth texture node.
	 * @param {TextureNode} velocityNode - Current scene velocity texture node.
	 * @param {Camera} camera - Active camera.
	 * @param {boolean} [transparent=false] - Enable 4D premultiplied alpha variance clipping.
	 */
	constructor( beautyNode, depthNode, velocityNode, camera, transparent = false ) {

		super( beautyNode, depthNode, velocityNode, camera );

		this.isSharpTRAANode = true;
		this.transparent = Boolean( transparent );

		this._historyReset = uniform( 0 );
		this._forceHistoryReset = false;
		this._inUpdateBefore = false;
		this._resolveBuilt = false;

	}

	/**
	 * Marks temporal history invalid for the next rendered frame (used on discrete events:
	 * camera cut, timeline seek, playback toggle, scene edit, or explicit reset).
	 */
	resetHistory() {

		this._forceHistoryReset = true;
		this._jitterIndex = 0;

	}

	setSize( width, height ) {

		if ( ! this._inUpdateBefore && ( this._historyRenderTarget.width !== width || this._historyRenderTarget.height !== height ) ) {

			this._forceHistoryReset = true;

		}

		super.setSize( width, height );

	}

	updateBefore( frame ) {

		const beautyRenderTarget = this.beautyNode.isRTTNode
			? this.beautyNode.renderTarget
			: this.beautyNode.passNode?.renderTarget;

		const sizeChanged = beautyRenderTarget
			? ( this._historyRenderTarget.width !== beautyRenderTarget.texture.width ||
				this._historyRenderTarget.height !== beautyRenderTarget.texture.height )
			: false;

		this._historyReset.value = ( this._forceHistoryReset || sizeChanged ) ? 1 : 0;
		this._forceHistoryReset = false;

		this._inUpdateBefore = true;

		try {

			super.updateBefore( frame );

		} finally {

			this._inUpdateBefore = false;

		}

	}

	setup( builder ) {

		if ( builder.renderPipeline && ! builder.context.renderPipelineState.viewOffsetOwner ) {

			builder.context.renderPipelineState.viewOffsetOwner = this;

			this._needsPostProcessingSync = true;

			OnBeforeRenderPipeline( () => {

				const size = builder.renderer.getDrawingBufferSize( _size );
				this.setViewOffset( size.width, size.height );

			} );

			OnAfterRenderPipeline( () => {

				this.clearViewOffset();

			} );

		}

		if ( builder.renderer.reversedDepthBuffer === true ) {

			this._historyRenderTarget.depthTexture.type = FloatType;

		}

		if ( builder.context.velocity !== undefined ) {

			this._velocityNode = builder.context.velocity;

		} else {

			this._velocityNode = velocity;

		}

		if ( this._resolveBuilt ) {

			return this._textureNode;

		}

		// Karis-style luminance compression in YCoCg space: prevents single bright HDR specular
		// highlights from exploding variance while preserving exact round-trip up to the 60,000 HDR cap.
		const rgbToToneYCoCg = ( rgb ) => {

			const ycocg = rgbToYCoCg( rgb ).toConst();
			return ycocg.div( ycocg.x.add( 1.0 ) ).toConst();

		};

		const toneYCoCgToRGB = ( toneYCoCg ) => {

			const invScale = float( 1.0 ).div( max( float( 1.0 ).sub( toneYCoCg.x ), float( 1e-6 ) ) ).toConst();
			return yCoCgToRGB( toneYCoCg.mul( invScale ) ).max( 0.0 ).toConst();

		};

		const offsets = [
			[ - 1, - 1 ],
			[ - 1, 1 ],
			[ 1, - 1 ],
			[ 1, 1 ],
			[ 1, 0 ],
			[ 0, - 1 ],
			[ 0, 1 ],
			[ - 1, 0 ]
		];

		const varianceClippingOpaque = Fn( ( [ positionTexel, textureSize, currentColor, historyColor, motionFactor ] ) => {

			const maxTexel = ivec2( textureSize ).sub( ivec2( 1 ) ).max( ivec2( 0 ) ).toConst();
			const centerTexel = clamp( ivec2( floor( positionTexel ) ), ivec2( 0 ), maxTexel ).toConst();

			const centerYCoCg = rgbToToneYCoCg( currentColor.rgb );
			const moment1 = centerYCoCg.toVar();
			const moment2 = centerYCoCg.pow2().toVar();
			const boxMin = centerYCoCg.toVar();
			const boxMax = centerYCoCg.toVar();

			for ( const [ x, y ] of offsets ) {

				const tap = clamp( centerTexel.add( ivec2( x, y ) ), ivec2( 0 ), maxTexel );
				const neighborRGB = this.beautyNode.load( tap ).rgb.max( 0.0 ).toConst();
				const neighborYCoCg = rgbToToneYCoCg( neighborRGB );
				moment1.addAssign( neighborYCoCg );
				moment2.addAssign( neighborYCoCg.pow2() );
				boxMin.assign( min( boxMin, neighborYCoCg ) );
				boxMax.assign( max( boxMax, neighborYCoCg ) );

			}

			const N = float( offsets.length + 1 );
			const mean = moment1.div( N ).toConst();
			const stillWeight = motionFactor.oneMinus().pow2().toConst();
			const lumaContrast = boxMax.x.sub( boxMin.x ).clamp( 0.0, 1.0 ).toConst();

			// Gentler static clipping on high-frequency specular edges while staying tight under motion,
			// always bounded by the exact 3x3 [boxMin, boxMax] to suppress Catmull-Rom ringing.
			const gamma = mix( 0.75, 1.25, stillWeight ).add( lumaContrast.mul( stillWeight ).mul( 0.25 ) ).toConst();
			const variance = moment2.div( N ).sub( mean.pow2() ).max( 0.0 ).sqrt().mul( gamma ).toConst();

			const minColor = max( mean.sub( variance ), boxMin ).toConst();
			const maxColor = max( min( mean.add( variance ), boxMax ), minColor ).toConst();

			const historyYCoCg = rgbToToneYCoCg( historyColor.rgb.max( 0.0 ) );
			const clippedYCoCg = clipAABB3D( historyYCoCg, minColor, maxColor ).toConst();
			return vec4( toneYCoCgToRGB( clippedYCoCg ), currentColor.a );

		} );

		const varianceClippingTransparent = Fn( ( [ positionTexel, textureSize, currentColor, historyColor, motionFactor ] ) => {

			const maxTexel = ivec2( textureSize ).sub( ivec2( 1 ) ).max( ivec2( 0 ) ).toConst();
			const centerTexel = clamp( ivec2( floor( positionTexel ) ), ivec2( 0 ), maxTexel ).toConst();

			const moment1 = currentColor.toVar();
			const moment2 = currentColor.pow2().toVar();
			const boxMin = currentColor.toVar();
			const boxMax = currentColor.toVar();

			for ( const [ x, y ] of offsets ) {

				const tap = clamp( centerTexel.add( ivec2( x, y ) ), ivec2( 0 ), maxTexel );
				const neighbor = this.beautyNode.load( tap ).max( 0.0 ).toConst();
				moment1.addAssign( neighbor );
				moment2.addAssign( neighbor.pow2() );
				boxMin.assign( min( boxMin, neighbor ) );
				boxMax.assign( max( boxMax, neighbor ) );

			}

			const N = float( offsets.length + 1 );
			const mean = moment1.div( N ).toConst();
			const gamma = mix( 0.5, 1.0, motionFactor.oneMinus().pow2() ).toConst();
			const variance = moment2.div( N ).sub( mean.pow2() ).max( 0.0 ).sqrt().mul( gamma ).toConst();

			// Intersecting variance bounds with [boxMin, boxMax] guarantees anti-ringing on Catmull-Rom
			// lobes and exact vec4(0) when the 3x3 neighborhood is empty transparent sky.
			const minColor = max( mean.sub( variance ), boxMin ).toConst();
			const maxColor = max( min( mean.add( variance ), boxMax ), minColor ).toConst();

			return clipAABB4D( historyColor, minColor, maxColor );

		} );

		const subpixelCorrection = Fn( ( [ velocityUV, textureSize ] ) => {

			const velocityTexel = velocityUV.mul( textureSize );
			const phase = velocityTexel.fract().abs();
			const weight = max( phase, phase.oneMinus() );
			return weight.x.mul( weight.y ).oneMinus().div( 0.75 );

		} ).setLayout( {
			name: 'subpixelCorrection',
			type: 'float',
			inputs: [
				{ name: 'velocityUV', type: 'vec2' },
				{ name: 'textureSize', type: 'ivec2' }
			]
		} );

		const historyNode = texture( this._historyRenderTarget.texture );

		const resolve = Fn( () => {

			const uvNode = uv();
			const textureSize = this.beautyNode.size();
			const positionTexel = uvNode.mul( textureSize ).toConst();

			const currentDepth = sampleCurrentDepth( this.depthNode, positionTexel, this._cameraNearFar );
			const closestDepth = currentDepth.get( 'closestDepth' );
			const closestPositionTexel = currentDepth.get( 'closestPositionTexel' );
			const farthestDepth = currentDepth.get( 'farthestDepth' );

			const offsetUV = this.velocityNode.load( closestPositionTexel ).xy.mul( vec2( 0.5, - 0.5 ) ).toConst();

			const historyUV = uvNode.sub( offsetUV ).toConst();
			const previousDepth = samplePreviousDepth(
				this._previousDepthNode,
				historyUV,
				this._previousCameraProjectionMatrixInverse,
				this._previousCameraWorldMatrix,
				this._cameraWorldMatrixInverse,
				this._cameraNearFar,
				this.camera
			);

			const isValidUV = historyUV.greaterThanEqual( 0 ).all().and( historyUV.lessThanEqual( 1 ).all() );
			const isEdge = farthestDepth.sub( closestDepth ).greaterThan( this.edgeDepthDiff );
			const isDisocclusion = closestDepth.sub( previousDepth ).greaterThan( this.depthThreshold );
			const notReset = this._historyReset.lessThan( 0.5 );
			const hasValidHistory = isValidUV.and( isEdge.or( isDisocclusion.not() ) ).and( notReset ).toConst();

			const currentColor = this.beautyNode.sample( uvNode ).max( 0.0 ).toConst();
			const historyColor = sampleHistoryCatmullRom( historyNode, historyUV, textureSize ).toConst();

			const motionFactor = uvNode.sub( historyUV ).mul( textureSize ).length().div( this.maxVelocityLength ).saturate().toConst();
			const currentWeight = float( 0.05 ).toVar();

			if ( this.useSubpixelCorrection ) {

				currentWeight.addAssign( subpixelCorrection( offsetUV, textureSize ).mul( 0.25 ) );

			}

			const blendedWeight = currentWeight.add( motionFactor ).saturate().toConst();
			currentWeight.assign( hasValidHistory.select( blendedWeight, float( 1.0 ) ) );

			const clippedHistoryColor = this.transparent
				? varianceClippingTransparent( positionTexel, textureSize, currentColor, historyColor, motionFactor )
				: varianceClippingOpaque( positionTexel, textureSize, currentColor, historyColor, motionFactor );

			return flickerReduction( currentColor, clippedHistoryColor, currentWeight );

		} );

		this._resolveMaterial.fog = false;
		this._resolveMaterial.contextNode = context( builder.getSharedContext() );
		this._resolveMaterial.fragmentNode = resolve();
		this._resolveMaterial.needsUpdate = true;
		this._resolveBuilt = true;

		return this._textureNode;

	}

}

export default SharpTRAANode;

/**
 * TSL helper for creating a SharpTRAANode (5-tap Catmull-Rom + YCoCg / 4D transparent clipping).
 *
 * @param {Node<vec4>} beautyNode - Input color node.
 * @param {TextureNode} depthNode - Scene depth texture node.
 * @param {TextureNode} velocityNode - Scene velocity texture node.
 * @param {Camera} camera - Active camera.
 * @param {boolean} [transparent=false] - Enable 4D premultiplied alpha variance clipping.
 * @returns {SharpTRAANode}
 */
export const sharpTRAA = ( beautyNode, depthNode, velocityNode, camera, transparent = false ) =>
	new SharpTRAANode( convertToTexture( beautyNode ), depthNode, velocityNode, camera, transparent );
