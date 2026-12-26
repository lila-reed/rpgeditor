import { alphaMask, drawSprite } from '/sprites.mjs'
import { createProjection, groundCommands, compareDepth, foregroundOpacity } from '/rpgview/index.mjs'
import { terrain } from '/canvas.mjs'

export function sprite(ctx, sprites, f, x, y, facing = 0, expression) {
  if (!f) {
    ctx.fillStyle = '#f57983'
    ctx.fillRect(x - 9, y - 24, 18, 24)
    return
  }
  drawSprite(
    ctx,
    sprites,
    f.x + f.width * (facing % f.directions),
    f.y,
    f.width,
    f.height,
    x - f.width / 2,
    y - f.foot,
    expression,
  )
}
export function thumbnail(pack, key, size = 56) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d'),
    f = pack.atlas[key]
  if (f) {
    const scale = (size - 6) / Math.max(f.width * 0.84, f.foot - f.top + 8)
    ctx.imageSmoothingEnabled = false
    ctx.translate(size / 2, size / 2)
    ctx.scale(scale, scale)
    sprite(ctx, pack.sprites, f, 0, (f.foot - f.top) / 2)
  }
  return canvas
}

export function surface(canvas, options) {
  const { pack, ui, point, read } = options
  const ctx = canvas.getContext('2d')
  let scale,
    ox,
    oy,
    projection,
    hover,
    drag,
    regions = []
  function diamond(p, fill, stroke) {
    const { x, y } = projection.project(p)
    ctx.beginPath()
    ctx.moveTo(x - 32, y)
    ctx.lineTo(x, y - 16)
    ctx.lineTo(x + 32, y)
    ctx.lineTo(x, y + 16)
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = stroke
    ctx.lineWidth = 1 / scale
    ctx.stroke()
  }
  function draw() {
    const map = read()
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const ratio = devicePixelRatio || 1
    canvas.width = w * ratio
    canvas.height = h * ratio
    const cols = map.tiles[0].length,
      rows = map.tiles.length
    projection = createProjection(cols, rows, 32, 16, map.rise)
    scale = Math.min(w / ((cols + rows) * 32 + 42), h / ((cols + rows) * 16 + 206)) * ui.zoom
    ox = w / 2 + ui.panX
    oy = h / 2 + (map.indoor ? 55 : map.dynamic ? 40 : 0) * scale + ui.panY
    ctx.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * ox, ratio * oy)
    ctx.imageSmoothingEnabled = false
    for (const c of groundCommands(map, projection.project)) {
      if (c.op === 'base') sprite(ctx, pack.sprites, pack.atlas[c.sprite], 0, 0)
      else terrain(ctx, c)
    }
    if (ui.grid)
      map.tiles.forEach((row, y) =>
        [...row].forEach((tile, x) =>
          diamond({ x, y }, 'transparent', tile === ' ' ? '#acc7e01c' : '#14253755'),
        ),
      )
    if (hover) diamond(hover, '#9fffd95c', '#e4fff7')
    regions = []
    const actors = [
      ...(map.foreground ?? []).map((e) => ({ ...e, foreground: true })),
      ...map.entities.filter((e) => e.active !== false || ui.selected === e.id),
      { ...map.player, player: true },
    ]
    if (hover && ui.tool === 'place') actors.push({ ...ui.brush, ...hover, ghost: true })
    const projected = actors.map((actor) => ({ ...actor, pos: projection.project(actor) }))
    const selected = ui.selected && map.entities.find((e) => e.id === ui.selected)
    const focus = projection.project(hover || selected || map.player)
    for (const actor of projected.sort(compareDepth)) {
      const { x, y } = actor.pos,
        f = pack.atlas[actor.sprite]
      if (actor.foreground) ctx.globalAlpha = foregroundOpacity(actor, f, focus)
      else if (actor.ghost) ctx.globalAlpha = 0.65
      else if (actor.player || actor.id === ui.selected)
        diamond(actor, actor.player ? '#ffdf6eaa' : '#66ffe599', '#fff')
      sprite(ctx, pack.sprites, f, x, y, actor.facing, actor.expression)
      ctx.globalAlpha = 1
      if (!f || actor.ghost || actor.foreground || (!actor.player && !actor.id)) continue
      if (!actor.player)
        regions.push({
          id: actor.id,
          x: x - f.width / 2,
          y: y - f.foot,
          w: f.width,
          h: f.height,
          sx: f.x + f.width * ((actor.facing || 0) % f.directions),
          sy: f.y,
        })
      if (actor.player || actor.id === ui.selected) {
        ctx.fillStyle = actor.player ? '#ffe17a' : '#71ffdb'
        ctx.beginPath()
        ctx.moveTo(x, y - f.foot + f.top - 4)
        ctx.lineTo(x - 7, y - f.foot + f.top - 14)
        ctx.lineTo(x + 7, y - f.foot + f.top - 14)
        ctx.fill()
      }
    }
    if (ui.cell) diamond(ui.cell, '#95ffef44', '#92ffeb')
  }
  const opaque = alphaMask(pack.sprites, 65)
  function locate(e) {
    const rect = canvas.getBoundingClientRect()
    const pos = { x: (e.clientX - rect.left - ox) / scale, y: (e.clientY - rect.top - oy) / scale }
    const p = projection.unproject(pos)
    const hit = regions.findLast((r) => {
      const dx = Math.floor(pos.x - r.x),
        dy = Math.floor(pos.y - r.y)
      return dx >= 0 && dy >= 0 && dx < r.w && dy < r.h && opaque(dx + r.sx, dy + r.sy)
    })
    return { cell: read().tiles[p.y]?.[p.x] != null ? p : null, hit: hit?.id }
  }
  canvas.onpointerdown = (e) => {
    if (!projection) return
    const { cell, hit } = locate(e)
    if (e.button === 1 || ui.tool === 'pan' || ui.tool === 'paint') {
      drag = { pan: e.button === 1 || ui.tool === 'pan', x: e.clientX, y: e.clientY }
      canvas.setPointerCapture(e.pointerId)
      if (!drag.pan && cell) point(cell, null, true)
      draw()
    } else if (cell || hit) point(cell, hit)
  }
  canvas.onpointermove = (e) => {
    if (!projection) return
    const { cell } = locate(e)
    options.coords.textContent = cell ? 'X  ' + cell.x + '    Y  ' + cell.y : 'X  —    Y  —'
    if (drag?.pan) {
      ui.panX += e.clientX - drag.x
      ui.panY += e.clientY - drag.y
      drag.x = e.clientX
      drag.y = e.clientY
    } else if (drag && cell && (hover?.x !== cell.x || hover?.y !== cell.y)) point(cell, null, true)
    hover = cell
    draw()
  }
  canvas.onpointerleave = () => {
    hover = null
    draw()
  }
  canvas.onpointerup = canvas.onpointercancel = () => {
    if (drag && !drag.pan) options.finish()
    drag = null
  }
  canvas.onwheel = (e) => {
    e.preventDefault()
    ui.zoom = Math.max(0.4, Math.min(5, ui.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))
    options.percent.textContent = Math.round(ui.zoom * 100) + '%'
    draw()
  }
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  draw()
  return { draw, dispose: () => observer.disconnect() }
}
