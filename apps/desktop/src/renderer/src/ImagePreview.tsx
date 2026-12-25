import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EvidencePreview } from '../../shared/bridge'
import './image-preview.css'

type Raster = Extract<EvidencePreview, { kind: 'image' }>
type Position = { scale: number; x: number; y: number; fitted: boolean }
type Point = { clientX: number; clientY: number }

function constrain(offset: number, overflow: number) {
  const limit = Math.max(0, overflow / 2)
  return Math.max(-limit, Math.min(limit, offset))
}

function Control({
  label,
  icon,
  click,
  disabled,
}: {
  label: string
  icon: string
  click: () => void
  disabled?: boolean
}) {
  return (
    <button title={label} aria-label={label} disabled={disabled} onClick={click}>
      <span aria-hidden="true" className={'icon ' + icon} />
    </button>
  )
}

function QuickLook({
  image,
  src,
  close,
  fail,
}: {
  image: Raster
  src: string
  close: () => void
  fail: () => void
}) {
  const { t } = useTranslation()
  const modal = useRef<HTMLDialogElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const drag = useRef<(Point & { id: number; x: number; y: number }) | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [position, setPosition] = useState<Position>({ scale: 1, x: 0, y: 0, fitted: true })
  const { width, height, name } = image

  function place(scale: number, x = 0, y = 0) {
    const area = surface.current!
    const fit = Math.min(area.clientWidth / width, area.clientHeight / height, 1)
    scale = Math.max(fit, Math.min(4, scale))
    return {
      scale,
      fitted: scale === fit,
      x: constrain(x, width * scale - area.clientWidth),
      y: constrain(y, height * scale - area.clientHeight),
    }
  }

  function zoom(factor: number, pointer?: Point) {
    const bounds = surface.current!.getBoundingClientRect()
    const x = pointer ? pointer.clientX - bounds.left - bounds.width / 2 : 0
    const y = pointer ? pointer.clientY - bounds.top - bounds.height / 2 : 0
    setPosition((old) => {
      const { scale } = place(old.scale * factor)
      const ratio = scale / old.scale
      return place(scale, x + (old.x - x) * ratio, y + (old.y - y) * ratio)
    })
  }

  const resize = useEffectEvent(() => {
    if (modal.current?.open)
      setPosition((old) => (old.fitted ? place(0) : place(old.scale, old.x, old.y)))
  })
  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault()
    const delta = event.deltaY * (event.ctrlKey ? 0.012 : 0.003)
    zoom(Math.exp(-Math.max(-0.35, Math.min(0.35, delta))), event)
  })
  useLayoutEffect(() => {
    const dialog = modal.current!
    const area = surface.current!
    dialog.showModal()
    const observer = new ResizeObserver(resize)
    observer.observe(area)
    area.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      area.removeEventListener('wheel', wheel)
      dialog.close()
    }
  }, [width, height])

  const { scale, x, y, fitted } = position
  const fit = () => setPosition(place(0))
  const actual = () => setPosition(place(1, x, y))
  const pan = (dx: number, dy: number) => setPosition(place(scale, x + dx, y + dy))
  return (
    <dialog
      className="quick-look"
      ref={modal}
      aria-label={name}
      data-expanded={expanded}
      style={{ '--ratio': width / height } as React.CSSProperties}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
      onCancel={close}
      onKeyDown={(event) => {
        const keys: Record<string, () => void> = {
          Escape: close,
          ' ': close,
          '0': fit,
          '1': actual,
          '+': () => zoom(1.35),
          '=': () => zoom(1.35),
          '-': () => zoom(1 / 1.35),
          ArrowRight: () => pan(-64, 0),
          ArrowLeft: () => pan(64, 0),
          ArrowDown: () => pan(0, -64),
          ArrowUp: () => pan(0, 64),
        }
        if (Object.hasOwn(keys, event.key)) {
          event.preventDefault()
          event.stopPropagation()
          keys[event.key]()
        }
      }}
    >
      <div className="image-controls">
        <Control label={t('closeImage')} icon="i-lucide-x" click={close} />
        <b title={name}>{name}</b>
        <Control
          label={t('zoomOut')}
          icon="i-lucide-zoom-out"
          click={() => zoom(1 / 1.35)}
          disabled={fitted}
        />
        <button className="zoom-percent" onClick={actual} title={t('actualSize')}>
          {Math.round(scale * 100)}%
        </button>
        <Control
          label={t('zoomIn')}
          icon="i-lucide-zoom-in"
          click={() => zoom(1.35)}
          disabled={scale >= 4}
        />
        <Control label={t('fitImage')} icon="i-lucide-scan" click={fit} />
        <span className="image-divider" />
        <Control
          label={expanded ? t('compactImage') : t('expandImage')}
          icon={expanded ? 'i-lucide-minimize' : 'i-lucide-maximize'}
          click={() => setExpanded(!expanded)}
        />
      </div>
      <div
        ref={surface}
        className="image-surface"
        style={{ cursor: fitted ? 'zoom-in' : 'grab' }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return
          drag.current = {
            id: event.pointerId,
            clientX: event.clientX,
            clientY: event.clientY,
            x,
            y,
          }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (start?.id === event.pointerId && !fitted)
            setPosition(
              place(
                scale,
                start.x + event.clientX - start.clientX,
                start.y + event.clientY - start.clientY,
              ),
            )
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
        onPointerUp={(event) => {
          const start = drag.current
          if (start?.id !== event.pointerId) return
          drag.current = null
          if (
            fitted &&
            Math.hypot(start.clientX - event.clientX, start.clientY - event.clientY) < 4
          )
            zoom(1 / scale, event)
        }}
        onDoubleClick={fit}
      >
        <img
          draggable={false}
          src={src}
          alt={name}
          onError={fail}
          style={{
            width: width * scale,
            height: height * scale,
            transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
          }}
        />
      </div>
    </dialog>
  )
}

export default function ImagePreview({
  image,
  size,
  onDecoded,
}: {
  image: Raster
  size: string
  onDecoded: (success: boolean) => void
}) {
  const { t } = useTranslation()
  const thumbnail = useRef<HTMLImageElement>(null)
  // Browser dimensions include EXIF rotation. The file header describes encoded pixels.
  const [dimensions, setDimensions] = useState({ width: image.width, height: image.height })
  const [failed, setFailed] = useState(false)
  const [src, setSrc] = useState('')
  function open() {
    setSrc(thumbnail.current!.src)
  }
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (failed) return
    const url = URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: image.mime }))
    thumbnail.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [image, failed])
  function fail() {
    setFailed(true)
    onDecoded(false)
  }
  function close() {
    setSrc('')
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }
  if (failed)
    return (
      <p className="evidence-details" role="status">
        {image.mime.slice(6).toUpperCase()} · {size} · {t('invalidImage')}
      </p>
    )
  return (
    <div className="image-container">
      <button
        ref={trigger}
        className="image-preview"
        onClick={open}
        aria-label={t('openImagePreview')}
        title={t('openImagePreview')}
      >
        <img
          ref={thumbnail}
          alt={image.name}
          onError={fail}
          onLoad={({ currentTarget }) => {
            setDimensions({
              width: currentTarget.naturalWidth,
              height: currentTarget.naturalHeight,
            })
            onDecoded(true)
          }}
          draggable={false}
        />
        <span aria-hidden="true">
          <span className="icon i-lucide-expand" />
        </span>
      </button>
      <div className="image-meta">
        <span>
          {image.mime.slice(6).toUpperCase()}　{dimensions.width} × {dimensions.height}　{size}
        </span>
        <button onClick={open}>
          <span className="icon i-lucide-zoom-in" aria-hidden="true" />
          {t('quickLook')}
        </button>
      </div>
      {src && <QuickLook image={{ ...image, ...dimensions }} src={src} close={close} fail={fail} />}
    </div>
  )
}
