import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { ArrowLeft, PersonStanding } from 'lucide-react'
import AssetsPage from '../creative-canvas/assets/AssetsPage.tsx'
import { CreativeShellContext, type CreativeShell } from '../creative-canvas/home/creativeShell.ts'
import { canvasPath, posePath, recent } from './bridge.ts'
import { accessory, hasGuide, poseCard } from './builtin.ts'
import { photoStudio } from '../shootbinding/version.ts'
import { PosePreview } from './Preview.tsx'

export function Catalog({ home }: { home: string }) {
  const navigate = useNavigate()
  const canvas = useParams().canvasID || recent() || home
  const [blocked, block] = useState(false)
  const shell = useMemo<CreativeShell>(
    () => ({
      setHomeRecent: () => {},
      refreshSidebar: () => {},
      setNavigationBlocked: block,
      builtinPosePreview: (id) => {
        const card = poseCard(id)
        return card && hasGuide(id) ? <PosePreview entry={card.builtin} /> : null
      },
      builtinAction: (kind, id) => {
        const tool = kind === 'model' ? accessory(id) : undefined
        if (kind === 'model' && !tool) return null
        const apply = (side?: 'left' | 'right') =>
          navigate(
            (photoStudio && kind === 'pose'
              ? canvasPath(canvas) + '?poseAsset='
              : posePath(canvas) + '?asset=') +
              encodeURIComponent(id) +
              (side ? '&hand=' + side : ''),
          )
        return tool?.type === 'hand' ? (
          <>
            <button className="btn" type="button" onClick={() => apply('left')}>
              左手试用
            </button>
            <button className="btn btn-primary" type="button" onClick={() => apply('right')}>
              右手试用
            </button>
          </>
        ) : (
          <button className="btn btn-primary" type="button" onClick={() => apply()}>
            <PersonStanding size={15} />
            {kind === 'pose' ? '分镜预演' : tool?.type === 'body' ? '切换预演素体' : '放入分镜预演'}
          </button>
        )
      },
      assetAction: (a) =>
        a.kind === 'pose' || a.kind === 'image' ? (
          <button
            className="btn btn-primary"
            type="button"
            onClick={() =>
              navigate(
                (photoStudio && a.kind === 'pose'
                  ? canvasPath(canvas) + '?poseAsset='
                  : posePath(canvas) + '?asset=') + encodeURIComponent(a.id),
              )
            }
          >
            <PersonStanding size={15} />
            分镜预演
          </button>
        ) : null,
    }),
    [navigate, canvas],
  )
  return (
    <CreativeShellContext.Provider value={shell}>
      <div
        className="cc-workspace pr-shell"
        onClickCapture={(e) => {
          if (blocked && e.target instanceof Element && e.target.closest('a[href]')) e.preventDefault()
        }}
      >
        <nav className="pr pr-top pr-row">
          <Link className="pr-flat" to={posePath(canvas)}>
            <ArrowLeft />
            返回分镜预演
          </Link>
          <div className="pr-divider" />
          <Link className="pr-flat" to={canvasPath(canvas)}>
            返回画布
          </Link>
        </nav>
        <AssetsPage />
      </div>
    </CreativeShellContext.Provider>
  )
}
