export type Size = { width: number, height: number }

export type Point = { x: number, y: number }

/** `scale` over the fitted size, and the shift of the image's centre from the view's centre, in pixels. */
export type Zoom = { scale: number, x: number, y: number }

export const FIT: Zoom = { scale: 1, x: 0, y: 0 }

export const MAX_SCALE = 8

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** A picture of `natural` size shown whole inside `view`, never enlarged. */
export const fitSize = (natural: Size, view: Size): Size => {
  const scale = Math.min(1, view.width / natural.width, view.height / natural.height)
  return Number.isFinite(scale) && scale > 0 ? { width: natural.width * scale, height: natural.height * scale } : { width: 0, height: 0 }
}

/** Keeps the scaled picture over the view: it never moves in past an edge, and stays centred along a side it does not fill. */
export const bounded = (zoom: Zoom, image: Size, view: Size): Zoom => {
  const x = Math.max(0, (image.width * zoom.scale - view.width) / 2)
  const y = Math.max(0, (image.height * zoom.scale - view.height) / 2)
  return { scale: zoom.scale, x: clamp(zoom.x, -x, x), y: clamp(zoom.y, -y, y) }
}

/** Scales to `scale`, between fit and `MAX_SCALE`, keeping the point `at` (from the view's centre) where it is. */
export const zoomTo = (zoom: Zoom, scale: number, at: Point, image: Size, view: Size): Zoom => {
  const next = clamp(scale, 1, MAX_SCALE)
  const ratio = next / zoom.scale
  return bounded({ scale: next, x: at.x - (at.x - zoom.x) * ratio, y: at.y - (at.y - zoom.y) * ratio }, image, view)
}

/** Fit when zoomed in, else twice the fitted size at `at`. */
export const toggled = (zoom: Zoom, at: Point, image: Size, view: Size): Zoom =>
  (zoom.scale > 1 ? FIT : zoomTo(zoom, 2, at, image, view))

/** A wheel step of `deltaY` pixels about `at`: up zooms in. */
export const wheeled = (zoom: Zoom, deltaY: number, at: Point, image: Size, view: Size): Zoom =>
  zoomTo(zoom, zoom.scale * Math.exp(-deltaY / 300), at, image, view)

export const panned = (zoom: Zoom, by: Point, image: Size, view: Size): Zoom =>
  bounded({ ...zoom, x: zoom.x + by.x, y: zoom.y + by.y }, image, view)
