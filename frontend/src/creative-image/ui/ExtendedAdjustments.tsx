import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { shortcutLabel } from '../state/keymap'
import { useAdjustmentDrag } from './useAdjustmentDrag'
import { Minus, Plus } from 'lucide-react'
import { DarkroomSelect } from '../../creative-canvas/components/DarkroomSelect'
import { gradientColor } from '../engine/adjustment'
import { colorRanges, defaultAdjustment, type Adjustment, type Stop } from '../state/adjustment'
import { colorCube, parseColorCube } from '../state/colorLookup'

export type Numeric = (name: string, value: number, set: (v: number) => Adjustment,
  min?: number, max?: number, axis?: string, reset?: number, scale?: number, altPreviewHint?: string) => React.ReactNode

type Props = {
  value: Exclude<Adjustment, { type: 'levels' | 'curves' | 'color_balance' | 'hue_saturation' }>
  numeric: Numeric
  apply: (a: Adjustment) => void
  start: () => void
  preview: (a: Adjustment | null) => void
  commit: (a: Adjustment) => void
  disabled: boolean
}

const names = ['红色','黄色','绿色','青色','蓝色','洋红','白色','中性色','黑色']
const colors = colorRanges.map((value,i) => ({ value, label: names[i] }))
const outputs = [{ value: 'red', label: '红色' }, { value: 'green', label: '绿色' }, { value: 'blue', label: '蓝色' }] as const
const hex = (c: number) => '#' + c.toString(16).padStart(6,'0')
const filters = [
  { value: '#ec8a00', label: '加温滤镜 (85)' }, { value: '#eb1b00', label: '加温滤镜 (LBA)' },
  { value: '#006dff', label: '冷却滤镜 (80)' }, { value: '#00b5ff', label: '冷却滤镜 (82)' },
  { value: '#704214', label: '深褐色' }, { value: '#ff0000', label: '红色' },
  { value: '#00ff00', label: '绿色' }, { value: '#0000ff', label: '蓝色' },
]

// The native picker emits many input events before one change. Keep
// the original settings for the whole gesture, including the selected stop.
function Swatch({ color, label, edit, patch }: {
  color: number
  label: string
  edit: Props
  patch: (c: number) => Adjustment
}) {
  const input = useRef<HTMLInputElement>(null)
  const active = useRef<{ original: number; patch: typeof patch } | null>(null)
  const { disabled, start, preview, commit } = edit
  useLayoutEffect(() => {
    const el = input.current!
    if (!active.current) el.value = hex(color)
    const confirm = () => {
      if (disabled) return
      const gesture = active.current
      active.current = null
      const next = parseInt(el.value.slice(1),16)
      if (next === (gesture?.original ?? color)) return preview(null)
      if (!gesture) start()
      commit((gesture?.patch ?? patch)(next))
    }
    const cancel = () => {
      const gesture = active.current
      if (!gesture) return
      active.current = null
      el.value = hex(gesture.original)
      preview(null)
    }
    const key = (e: KeyboardEvent) => {
      if (active.current && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }
    }
    if (disabled) cancel()
    el.addEventListener('change',confirm)
    el.addEventListener('cancel',cancel)
    el.addEventListener('blur',cancel)
    window.addEventListener('keydown',key,true)
    return () => {
      el.removeEventListener('change',confirm)
      el.removeEventListener('cancel',cancel)
      el.removeEventListener('blur',cancel)
      window.removeEventListener('keydown',key,true)
    }
  })
  return <label>{label}<input ref={input} type="color" defaultValue={hex(color)} disabled={disabled}
    onInput={e => {
      if (disabled) return
      if (!active.current) {
        active.current = { original: color, patch }
        start()
      }
      preview(active.current.patch(parseInt(e.currentTarget.value.slice(1),16)))
    }}/></label>
}

export function ExtendedAdjustments(props: Props) {
  const { value: a, apply, numeric, disabled } = props
  const [range,setRange] = useState<typeof colorRanges[number]>('reds')
  const [output,setOutput] = useState<typeof outputs[number]['value']>('red')
  function flag(label: string, checked: boolean, set: (v: boolean) => Adjustment) {
    return <label><input type="checkbox" disabled={disabled} checked={checked}
      onChange={e => apply(set(e.target.checked))}/>{label}</label>
  }
  switch (a.type) {
    case 'vibrance':
    case 'brightness_contrast': {
      const update = (key: 'temperature' | 'tint' | 'saturation', n: number): Adjustment => {
        const next = structuredClone(a)
        if (next.type === 'brightness_contrast' && n === 0) delete next.settings[key]
        else next.settings[key] = n
        return next
      }
      return <>
        {a.type === 'brightness_contrast' && <>
          {numeric('亮度', a.settings.brightness, brightness => ({ ...a, settings: { ...a.settings, brightness } }), -150, 150)}
          {numeric('对比度', a.settings.contrast, contrast => ({ ...a, settings: { ...a.settings, contrast } }), -50)}
        </>}
        {numeric('色温', a.settings.temperature ?? 0, n => update('temperature',n), -100,100,'temperature')}
        {numeric('色调', a.settings.tint ?? 0, n => update('tint',n), -100,100,'tint')}
        {a.type === 'vibrance' && numeric('自然饱和度', a.settings.vibrance,
          vibrance => ({ ...a, settings: { ...a.settings, vibrance } }), -100,100,'saturation')}
        {numeric('饱和度', a.settings.saturation ?? 0, n => update('saturation',n), -100,100,'saturation')}
      </>
    }
    case 'exposure': return <>
      {numeric('曝光度', a.settings.exposure, exposure => ({ ...a,settings: { ...a.settings,exposure } }),-2000,2000,undefined,0,100)}
      {numeric('位移', a.settings.offset, offset => ({ ...a,settings: { ...a.settings,offset } }),-5000,5000,undefined,0,10000)}
      {numeric('灰度系数', a.settings.gamma, gamma => ({ ...a,settings: { ...a.settings,gamma } }),1,999,undefined,100,100)}
    </>
    case 'clarity_dehaze': {
      const update = (key: 'sharpness' | 'masking', n: number) => {
        const settings = { ...a.settings }
        if (n === 0) delete settings[key]
        else settings[key] = n
        return { ...a, settings }
      }
      const hint = shortcutLabel('按住 Alt 拖动预览蒙版，白色区域会锐化，黑色区域受保护')
      return <>
        {numeric('清晰度', a.settings.clarity, clarity => ({ ...a,settings: { ...a.settings,clarity } }))}
        {numeric('去雾', a.settings.dehaze, dehaze => ({ ...a,settings: { ...a.settings,dehaze } }))}
        {numeric('锐度', a.settings.sharpness ?? 0, n => update('sharpness',n),0)}
        {numeric('锐化蒙版', a.settings.masking ?? 0, n => update('masking',n),0,100,undefined,0,1,hint)}
      </>
    }
    case 'grain': return <>
      {numeric('数量',a.settings.amount, amount => ({ ...a,settings: { ...a.settings,amount } }),0)}
      {numeric('大小',a.settings.size, size => ({ ...a,settings: { ...a.settings,size } }),0,100,undefined,25)}
      {numeric('粗糙度',a.settings.roughness, roughness => ({ ...a,settings: { ...a.settings,roughness } }),0,100,undefined,50)}
    </>
    case 'selective_color': return <>
      <div className="cc-adjust-pair">
        <DarkroomSelect size="sm" ariaLabel="可选颜色范围" options={colors} value={range} onChange={setRange}/>
        <button className="btn is-compact" type="button" disabled={disabled}
          onClick={() => apply({ ...a, settings: { ...a.settings, [range]: [0,0,0,0] } })}>重置此颜色</button>
      </div>
      {['青色','洋红','黄色','黑色'].map((name,i) => numeric(name,a.settings[range][i],n =>
        ({ ...a,settings: { ...a.settings,[range]: a.settings[range].with(i,n) } }),-100,100,
        ['red-cyan','tint','temperature','black'][i]))}
      <div className="cc-adjust-tools">
        {[false,true].map(absolute => <label key={String(absolute)}><input type="radio"
          name="selective-method" disabled={disabled} checked={absolute === a.settings.absolute}
          onChange={() => apply({ ...a,settings: { ...a.settings,absolute } })}/>{absolute ? '绝对' : '相对'}</label>)}
      </div>
    </>
    case 'black_white': return <>
      <div className="cc-adjust-pair">
        {flag('着色',a.settings.tint,tint => ({ ...a,settings: { ...a.settings,tint } }))}
        <Swatch label="色调" color={a.settings.color} edit={props}
          patch={color => ({ ...a,settings: { ...a.settings,color,tint:true } })}/>
      </div>
      {a.settings.weights.map((v,i) => numeric(names[i],v,n => ({ ...a,settings: {
        ...a.settings, weights: a.settings.weights.with(i,n),
      } }),-200,300,colorRanges[i],defaultAdjustment('black_white').settings.weights[i]))}
    </>
    case 'photo_filter': {
      const update = (color: number): Adjustment => ({ ...a,settings: { ...a.settings,color } })
      return <>
        <div className="cc-adjust-pair">
          <DarkroomSelect size="sm" ariaLabel="滤镜预设" options={filters} value={hex(a.settings.color)}
            disabled={disabled} placeholder="自定" onChange={v => apply(update(parseInt(v.slice(1),16)))}/>
          <Swatch label="颜色" color={a.settings.color} edit={props} patch={update}/>
        </div>
        {numeric('浓度',a.settings.density,density => ({ ...a,settings: { ...a.settings,density } }),0,100,undefined,25)}
        {flag('保持明度',a.settings.preserve_luminosity,preserve_luminosity => ({ ...a,settings: { ...a.settings,preserve_luminosity } }))}
      </>
    }
    case 'channel_mixer': {
      const key = a.settings.monochrome ? 'gray' : output
      const values = a.settings[key] ?? a.settings.red
      const reset = key === 'gray' ? [40,40,20,0] : defaultAdjustment('channel_mixer').settings[key]
      return <>
        <div className="cc-adjust-pair">
          {a.settings.monochrome ? <span>灰色输出</span> : <DarkroomSelect size="sm" ariaLabel="输出通道"
            options={outputs} value={output} onChange={setOutput}/>}
          {flag('单色',a.settings.monochrome,monochrome => ({ ...a, settings: {
            ...a.settings, monochrome, gray: a.settings.gray ?? (a.settings.monochrome ? a.settings.red : [40,40,20,0]),
          } }))}
        </div>
        {['红色','绿色','蓝色','常数'].map((name,i) => numeric(name,values[i],n =>
          ({ ...a,settings: { ...a.settings,[key]: values.with(i,n) } }),-200,200,
          ['reds','greens','blues'][i],reset[i]))}
        <span>总计 {values[0]+values[1]+values[2]}%</span>
      </>
    }
    case 'invert': return <span>已反相。可用图层不透明度调整强度。</span>
    case 'threshold': return numeric('阈值',a.settings.level,level => ({ ...a,settings: { level } }),1,255,'luminosity',128)
    case 'posterize': return numeric('色阶',a.settings.levels,levels => ({ ...a,settings: { levels } }),2,255,undefined,4)
    case 'gradient_map': return <GradientEditor {...props} value={a}/>
    case 'color_lookup': return <LookupEditor {...props} value={a}/>
  }
}

type Specific<T extends Adjustment['type']> = Props & { value: Extract<Adjustment,{ type: T }> }

const gradients: { label: string; stops: Stop[] }[] = [
  { label: '黑白', stops: [[0,0],[100,0xffffff]] },
  { label: '蓝调', stops: [[0,0x0c1833],[45,0x396990],[100,0xffffed]] },
  { label: '深褐', stops: [[0,0x190f09],[50,0xa07755],[100,0xfff8de]] },
  { label: '暮光', stops: [[0,0x230b45],[40,0x95456c],[70,0xf49961],[100,0xffefbe]] },
]

function GradientEditor(props: Specific<'gradient_map'>) {
  const { value: a, disabled, numeric, apply } = props
  const [selected,setSelected] = useState(0)
  const bar = useRef<HTMLDivElement>(null)
  const drag = useAdjustmentDrag<Adjustment>(props)
  const { stops } = a.settings
  const index = Math.min(stops.length-1,selected)
  const [pos,color] = stops[index]
  const low = (stops[index-1]?.[0] ?? -1) + 1
  const high = (stops[index+1]?.[0] ?? 101) - 1
  const removable = stops.length > 2
  const patch = (stops: Stop[]): Adjustment => ({ ...a,settings: { ...a.settings,stops } })
  const move = (n: number) => patch(stops.with(index,[Math.min(high,Math.max(low,n)),color]))
  const percent = (e: PointerEvent) => {
    const r = bar.current!.getBoundingClientRect()
    return Math.round((e.clientX-r.left)*100/r.width)
  }
  const add = (x: number) => {
    if (disabled || drag.active() || x<0 || x>100 || stops.length >= 16 || stops.some(([p]) => p===x)) return
    const i = stops.filter(([p]) => p<x).length
    setSelected(i)
    apply(patch(stops.toSpliced(i,0,[x,gradientColor(stops,x)])))
  }
  const addMid = () => {
    let x = 0, gap = 1
    const positions = [-1,...stops.map(([p]) => p),101]
    for (let i=1; i<positions.length; i++) {
      const width = positions[i]-positions[i-1]
      if (width > gap) { gap = width; x = positions[i]-Math.floor(width/2) }
    }
    add(x)
  }
  const remove = () => {
    if (!removable || disabled || drag.active()) return
    setSelected(Math.max(0,index-1))
    apply(patch(stops.toSpliced(index,1)))
  }
  return <>
    <div className="cc-adjust-pair">
      <DarkroomSelect size="sm" ariaLabel="渐变预设" disabled={disabled}
        options={gradients.map(g => ({ value: g.label,label: g.label }))} placeholder="自定渐变"
        value={gradients.find(g => JSON.stringify(g.stops) === JSON.stringify(stops))?.label ?? ''}
        onChange={label => { setSelected(0); apply(patch(gradients.find(g => g.label===label)!.stops)) }}/>
      <button className="btn is-icon" type="button" disabled={disabled || stops.length>=16} onClick={addMid}
        aria-label="添加色标" title="添加色标"><Plus size={14}/></button>
      <button className="btn is-icon" type="button" disabled={disabled || !removable} onClick={remove}
        aria-label="删除色标" title="删除色标"><Minus size={14}/></button>
    </div>
    <div className="cc-gradient-map" ref={bar} title="点击添加色标，拖动色标调整位置" data-adjustment-keys=""
      style={{ background: 'linear-gradient(to right,' + stops.map(([x,c]) => hex(c)+' '+x+'%').join(',') + ')' }}
      onPointerDown={e => { if (!e.button && e.target===e.currentTarget) add(percent(e)) }}>
      {stops.map(([x,c],i) => <button key={i} type="button" disabled={disabled} aria-label={'色标 '+(i+1)}
        title={x+'% '+hex(c)} aria-pressed={i===index} style={{ left:x+'%',background:hex(c) }}
        onClick={() => setSelected(i)}
        onPointerDown={e => {
          if (e.button || !e.isPrimary || drag.active()) return
          setSelected(i)
          const min = (stops[i-1]?.[0] ?? -1) + 1, max = (stops[i+1]?.[0] ?? 101) - 1
          drag.begin(e, p => patch(stops.with(i,[Math.min(max,Math.max(min,percent(p))),c])), a)
        }} {...drag.events}
        onKeyDown={e => {
          if (i!==index || drag.active()) return
          if (e.key==='Delete' || e.key==='Backspace') { e.preventDefault(); remove() }
          if (e.key==='ArrowRight' || e.key==='ArrowLeft') {
            e.preventDefault()
            apply(move(x+(e.key==='ArrowRight' ? 1 : -1)*(e.shiftKey ? 10 : 1)))
          }
        }}/>)}
    </div>
    <div className="cc-adjust-pair">
      <Swatch color={color} edit={props} label="颜色" patch={c => patch(stops.with(index,[pos,c]))}/>
      {(['reverse','dither'] as const).map(key => <label key={key}><input type="checkbox" checked={a.settings[key]}
        disabled={disabled} onChange={e => apply({ ...a,settings: { ...a.settings,[key]:e.target.checked } })}/>
        {key==='reverse' ? '反向' : '仿色'}</label>)}
    </div>
    {low<high ? numeric('位置',pos,move,low,high,undefined,
      index === 0 ? 0 : index === stops.length-1 ? 100 : Math.round((low+high)/2)) : <span>位置 {pos}%</span>}
  </>
}

function LookupEditor({ value: a, numeric, disabled, apply }: Specific<'color_lookup'>) {
  const [error,setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const { cube, strength } = a.settings
  const change = (cube: number[]) => {
    setError('')
    apply({ ...a,settings: { cube,strength } })
  }
  useLayoutEffect(() => {
    const input = file.current!
    input.value = ''
    return () => { input.value = '' }
  }, [a,disabled])
  return <>
    <div className="cc-adjust-pair">
      <button type="button" className="btn is-compact" disabled={disabled}
        onClick={() => change(colorCube((r,g,b) => [1.08*r+0.03,g*0.97+0.01,b*0.84]))}>暖阳</button>
      <button type="button" className="btn is-compact" disabled={disabled}
        onClick={() => change(colorCube((r,g,b) => [r*0.84,g*0.99,b*1.05+0.06]))}>冷调</button>
      <button type="button" className="btn is-compact" disabled={disabled} onClick={() => file.current?.click()}>载入 .cube</button>
      <input hidden type="file" accept=".cube" aria-label="三维查找表" ref={file} disabled={disabled}
        onChange={async e => {
          const input = e.currentTarget
          const selected = input.files?.[0]
          if (!selected) return
          try {
            if (selected.size > 16*1024*1024) throw new Error('文件不能超过 16 MB')
            const text = await selected.text()
            if (file.current === input && input.files?.[0] === selected) change(parseColorCube(text))
          } catch (err) {
            if (file.current === input) setError(err instanceof Error ? err.message : '无法读取查找表')
          } finally {
            if (input.files?.[0] === selected) input.value = ''
          }
        }}/>
    </div>
    {error && <span role="alert">{error}</span>}
    <span>{cube.length ? '已应用 17³ 查找表' : '选择预设或载入 2 至 65 阶三维查找表'}</span>
    {numeric('强度',strength,v => ({ ...a,settings: { cube,strength:v } }),0,100,undefined,100)}
  </>
}
