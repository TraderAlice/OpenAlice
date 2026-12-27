import { lazy, Suspense } from 'react'
import { CenteredLoading } from '../components/StateViews'

const TradingCanvasWorkbench = lazy(() => import('./canvas/TradingCanvasWorkbench'))

export function CanvasPage() {
  return (
    <div className="flex flex-1 min-h-0 min-w-0 flex-col h-full">
      <Suspense fallback={<CenteredLoading />}>
        <TradingCanvasWorkbench />
      </Suspense>
    </div>
  )
}
