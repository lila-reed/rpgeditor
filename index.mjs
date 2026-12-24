import { content, json } from '/content.mjs'
import { compose, mapData, orderMods, translate } from '/rpgview/packages.mjs'
import { surface, thumbnail } from './map.mjs'
import { actorPreview, drawSprite } from '/sprites.mjs'
import { portraitFor } from '/rpgview/menu.mjs'

const $ = (id) => document.getElementById(id)
const keys = (v) => Object.keys(v ?? {})
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  Object.assign(node, props)
  node.append(...children.flat(Infinity).filter((x) => x != null && x !== false))
  return node
}
const box = (className, ...items) => el('div', { className }, ...items)
const row = (...items) => box('row', ...items)
const label = (text) => el('h3', {}, text)
const note = (text) => el('p', {}, text)
const button = (text, fn, className = '', title = '') =>
  el('button', { className, title, onclick: fn }, text)
const active = (v) => (v ? 'active' : '')
const pairs = (items) => items.map((s) => (Array.isArray(s) ? s : [s, s]))
function select(options, value, change) {
  const node = el(
    'select',
    { onchange: (e) => change(e.target.value) },
    pairs(options).map(([id, name]) => el('option', { value: id, selected: value === id }, name)),
  )
  return node
}
let toastTimer
function toast(message) {
  $('toast').textContent = message
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4200)
}
window.addEventListener('unhandledrejection', (e) => toast(e.reason.message))
let info,
  pack,
  doc,
  ui,
  board,
  clean,
  undo = [],
  redo = [],
  pending = false,
  loading = 0
const tabs = {
  map: '地图',
  definitions: '物件',
  resources: '资源',
  events: '事件',
  triggers: '触发器',
  quests: '任务',
  dialogues: '对话',
  strings: '文本',
  code: '脚本',
  mod: '工程',
}
const icons = [
  'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16',
  'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
  'M3 4h18v16H3zM3 16l6-6 5 5 3-3 4 4M16 8h1',
  'M14 2L4 14h7l-1 8 10-13h-7z',
  'M3 3v6h6V3zM15 15v6h6v-6zM6 9v9h9M14 3h7v7M21 3l-8 8',
  'M5 5h14v17H5zM9 3h6v4H9zM8 14l3 3 5-6',
  'M3 4h18v13H10l-5 4v-4H3zM7 9h10M7 12h6',
  'M3 8V4h18v4M12 4v16M8 20h8',
  'M7 6l-6 6 6 6M17 6l6 6-6 6M14 3l-4 18',
  'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4',
]
function icon(i) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  const p = document.createElementNS(svg.namespaceURI, 'path')
  p.setAttribute('d', icons[i])
  svg.append(p)
  return svg
}
function init() {
  ui = {
    tab: 'map',
    map: 'main',
    tool: 'select',
    tile: '.',
    zoom: 1,
    panX: 0,
    panY: 0,
    grid: true,
    ids: {},
    lang: 'zh',
  }
  undo = []
  redo = []
}
const snapshot = () => ({
  data: structuredClone(doc.data),
  code: doc.code,
  files: { ...doc.files },
  imports: { ...doc.imports },
})
const stamp = () => JSON.stringify([doc.data, doc.code, doc.imports])
const dirty = () => doc && stamp() !== clean
function mark() {
  undo.push(snapshot())
  if (undo.length > 60) undo.shift()
  redo = []
}
function status() {
  $('state').textContent = dirty() ? '●  未保存' : '已同步'
  $('undo').disabled = !undo.length
  $('redo').disabled = !redo.length
}
function modify(fn, refresh = true) {
  mark()
  fn()
  if (refresh) render()
  else status()
}
async function historyStep(src, dest) {
  if (!src.length) return
  dest.push(snapshot())
  Object.assign(doc, src.pop())
  ui.selected = ui.cell = null
  await reload()
}
async function reload() {
  const ticket = ++loading
  const { data, imports } = doc
  try {
    const result = await content(info.mods, data.id, data, imports, undefined, {
      models: !!info.engine,
    })
    if (ticket !== loading) return
    pack = result
    render()
  } catch (e) {
    if (ticket !== loading) return
    ui.tab = 'mod'
    pack = { data, bases: [], atlas: {}, urls: {} }
    render()
    toast('请检查依赖与资源 · ' + e.message)
  }
}
async function open(id) {
  const project = await json('/api/project/' + id)
  doc = { ...project, files: {}, imports: {} }
  clean = stamp()
  init()
  await reload()
}
function canSwitch() {
  return !dirty() || confirm('放弃未保存的修改？')
}
async function save(mode) {
  if (pending) return
  if (document.querySelector('.raw[data-edited]')) return toast('请先应用 JSON，再保存工程')
  pending = true
  $('desk').inert = $('bar').inert = true
  try {
    const { data, code, files, revision } = doc
    orderMods([...info.mods.filter((m) => m.id !== data.id), data], data.id)
    if (info.engine) {
      const games = new Map()
      const { createGame } = await import('/rpgengine/index.mjs')
      for (const key of mapKeys()) {
        const map = mapData(pack.data, key)
        for (const actor of [map.player, ...map.entities])
          if (!pack.atlas[actor.sprite]) throw Error(key + ' · 图像不存在 ' + actor.sprite)
        games.set(
          key,
          createGame(map, {
            walkable: (t) => pack.data.terrain?.[t]?.walkable ?? ![' ', '~'].includes(t),
          }),
        )
      }
      for (const [key, game] of games) {
        for (const exit of mapData(pack.data, key).portals) {
          if (!game.passable(exit.x, exit.y) || !games.get(exit.to)?.passable(exit.tx, exit.ty))
            throw Error(key + ' · 出口或落点不可通行，请检查切换点')
        }
      }
    }
    const response = await fetch('/api/project', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lilarpg-editor': '1' },
      body: JSON.stringify({ data, code, files, revision, mode }),
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.error)
    info = await json('/api/packages')
    if (mode === 'save' || !info.development) {
      doc.revision = result.revision
      doc.files = {}
      doc.imports = {}
      clean = stamp()
      undo = []
      redo = []
      await reload()
    }
    toast((mode === 'save' ? '已保存 · ' : '已导出 · ') + result.path)
  } catch (e) {
    toast(e.message)
  } finally {
    pending = false
    $('desk').inert = $('bar').inert = false
  }
}
function ask(title, fields, done) {
  const modal = $('modal')
  const form = el('form', {}, el('h2', {}, title))
  for (const [key, name, value, options] of fields) {
    const control = Array.isArray(options)
      ? select(options, value, () => {})
      : el('input', { value, type: typeof value === 'number' ? 'number' : 'text', ...options })
    control.name = key
    form.append(el('label', {}, name, control))
  }
  const error = note('')
  form.append(
    error,
    row(
      button('取消', () => modal.close()),
      el('button', { className: 'primary', type: 'submit' }, '创建'),
    ),
  )
  form.querySelector('button').type = 'button'
  form.onsubmit = (e) => {
    e.preventDefault()
    try {
      done(Object.fromEntries(new FormData(form)))
      modal.close()
    } catch (e) {
      error.textContent = e.message
    }
  }
  modal.replaceChildren(form)
  modal.showModal()
}
const idField = [
  'id',
  '唯一 ID',
  '',
  {
    required: true,
    pattern: '[a-z0-9][a-z0-9_\\-]{0,63}',
    placeholder: '小写字母、数字、短横线或下划线',
  },
]
const titleField = ['title', '名称', '', { required: true }]
function unique(id, list) {
  if (['constructor', 'prototype', '__proto__'].includes(id) || list.includes(id))
    throw Error('此 ID 已被使用')
}
const emptyMap = (title, w = 9, h = 9) => ({
  title,
  tiles: Array(h).fill('.'.repeat(w)),
  dynamic: true,
  entities: [],
  portals: [],
  waterfalls: [],
  player: { x: Math.floor(w / 2), y: Math.floor(h / 2) },
})
function newMod() {
  if (!canSwitch()) return
  const bases = info.mods.map((m) => [m.id, m.title])
  ask(
    '新建 MOD',
    [
      idField,
      titleField,
      [
        'base',
        '继承素材与配置',
        bases.some(([k]) => k === 'starlighttown') ? 'starlighttown' : '',
        [['', '无基础包'], ...bases],
      ],
      [
        'template',
        '初始地图',
        'blank',
        [
          ['blank', '新建 9 × 9 空白地图'],
          ['inherit', '继承基础 MOD 的完整玩法'],
        ],
      ],
    ],
    ({ id, title, base, template }) => {
      unique(
        id,
        info.mods.map((m) => m.id),
      )
      if (template === 'inherit' && !base) throw Error('请选择基础包')
      const initial =
        template === 'inherit'
          ? { title }
          : { mode: 'story', subtitle: id.toUpperCase(), ...emptyMap(title), assetsOnly: !!base }
      if (!base) initial.player.sprite = 'scout'
      doc = {
        data: { id, requires: base ? [base] : [], ...initial },
        code: 'export function extend(previous, data) {\n  return {}\n}\n',
        files: {},
        imports: {},
      }
      clean = null
      init()
      reload()
    },
  )
}
const mapKeys = () => ['main', ...keys(pack.data.maps)]
function newMap() {
  ask(
    '新建地图',
    [
      idField,
      titleField,
      ...['宽度', '高度'].map((n, i) => [i ? 'h' : 'w', n, 9, { min: 2, max: 64, required: true }]),
    ],
    ({ id, title, w, h }) => {
      unique(id, mapKeys())
      modify(() => {
        doc.data.maps ??= {}
        doc.data.maps[id] = emptyMap(title, +w, +h)
        chooseMap(id)
      })
    },
  )
}
function chooseMap(id) {
  Object.assign(ui, {
    map: id,
    selected: null,
    cell: null,
    zoom: 1,
    panX: 0,
    panY: 0,
    tool: 'select',
  })
}
function editTab(key) {
  if (document.querySelector('.raw[data-edited]') && !confirm('放弃未应用的 JSON 修改？')) return
  ui.tab = key
  render()
}
function render() {
  board?.dispose()
  board = null
  pack.data = compose([...pack.bases, doc.data])
  const { data } = doc
  if (!mapKeys().includes(ui.map)) chooseMap('main')
  const list = info.mods.map((m) => [m.id, m.id === data.id ? data.title : m.title])
  if (!list.some(([id]) => id === data.id)) list.push([data.id, data.title])
  const undoBtn = button('↶', () => historyStep(undo, redo), 'square', '撤销 Ctrl+Z')
  undoBtn.id = 'undo'
  const redoBtn = button('↷', () => historyStep(redo, undo), 'square', '重做 Ctrl+Y')
  redoBtn.id = 'redo'
  const play = button(
    '▷  试玩',
    () => {
      if (dirty()) return toast('请先保存或导出当前修改')
      window.open('/#' + data.id, '_blank', 'noopener')
    },
    'play',
  )
  play.disabled = !info.engine
  $('bar').replaceChildren(
    row(el('img', { src: '/star.svg', width: 27 }), el('strong', {}, '星光工坊')),
    el('i'),
    select(list, data.id, (id) => (canSwitch() ? open(id) : render())),
    button('＋ 新建 MOD', newMod),
    box('spacer'),
    el('small', { id: 'state' }),
    undoBtn,
    redoBtn,
    el('i'),
    play,
    button('导出', () => save('export'), '', '导出至运行时目录'),
    ...(info.development ? [button('保存 MOD', () => save('save'), 'primary')] : []),
  )
  $('warnings').hidden = !info.warnings.length
  $('warnings').textContent = info.warnings.join(' · ')
  $('rail').replaceChildren(
    ...Object.entries(tabs).map(([key, name], i) =>
      button([icon(i), name], () => editTab(key), active(key === ui.tab)),
    ),
    box('spacer'),
    el('a', { href: '/', title: '游戏主菜单' }, '返回'),
  )
  $('status').replaceChildren(
    box('mode', '●  ' + (info.development ? '开发模式' : '运行模式')),
    el('span', {}, '@lilarpg/' + data.id),
    box('spacer'),
    el('span', {}, 'Ctrl + S  ' + (info.development ? '保存' : '导出')),
    el('span', {}, 'LILA RPG   /   0.1'),
  )
  status()
  $('work').className = ui.tab === 'map' ? 'map' : ''
  if (ui.tab === 'map') mapPage()
  else if (ui.tab === 'code') codePage()
  else if (ui.tab === 'mod') projectPage()
  else if (ui.tab === 'resources') resourcesPage()
  else listPage()
}

const options = (items) => [['', '— 未设置 —'], ...items]
const sprites = () => keys(pack.atlas).filter((k) => k !== 'ground')
const sounds = () =>
  options([...new Set([...(pack.data.audio?.effects ?? []), ...assetsOf('sound')])])
const songs = () =>
  options([
    ...new Set([
      ...keys(pack.urls).filter(
        (f) => /\.(ogg|mp3|wav)$/.test(f) && !pack.data.audio?.effects?.includes(f.split('.')[0]),
      ),
      ...assetsOf('music'),
    ]),
  ])
const assetsOf = (kind) =>
  keys(pack.data.resources).filter((k) => pack.data.resources[k].kind === kind)
const refs = (key) => options(keys(pack.data[key]))
function field(obj, key, name, type = 'text', changed = () => {}) {
  const value = obj[key] ?? ''
  const update = (v) => {
    if (v === '') delete obj[key]
    else obj[key] = v
    changed()
    const raw = document.querySelector('.raw')
    if (raw && !raw.dataset.edited) raw.value = JSON.stringify(doc.data, null, 2)
    pack.data = compose([...pack.bases, doc.data])
    status()
    board?.draw()
  }
  if (Array.isArray(type)) {
    const list = pairs(type)
    if (value && !list.some(([k]) => k === value)) list.push([value, value])
    return el(
      'label',
      {},
      name,
      select(list, value, (v) => {
        mark()
        update(v)
      }),
    )
  }
  if (type === 'check')
    return el(
      'label',
      { className: 'check' },
      el('input', {
        type: 'checkbox',
        checked: !!value,
        onchange: (e) => {
          mark()
          update(e.target.checked)
        },
      }),
      name,
    )
  const control =
    type === 'long' || type === 'lines' || type === 'code'
      ? el('textarea', { className: type === 'code' ? 'code' : '', spellcheck: false })
      : el('input', { type })
  control.value = type === 'lines' ? (value || []).join('\n') : value
  let fresh = true
  control.onfocus = () => (fresh = true)
  control.oninput = () => {
    if (fresh) {
      mark()
      fresh = false
    }
    const v = control.value
    update(type === 'lines' ? v.split('\n') : type === 'number' && v !== '' ? Number(v) : v)
  }
  return el('label', {}, name, control)
}
function links(obj, change) {
  return [
    field(obj, 'event', '互动事件', refs('events'), change),
    field(obj, 'dialogue', '对话', refs('dialogues'), change),
    field(obj, 'sound', '互动音效', sounds(), change),
    field(obj, 'music', '切换音乐', songs(), change),
  ]
}
function mapPage() {
  const id = ui.map
  const map = structuredClone(id === 'main' ? pack.data : pack.data.maps[id])
  const read = () => mapData(pack.data, id)
  const write = (...props) => {
    let dest = doc.data
    if (id !== 'main') {
      dest.maps ??= {}
      dest = dest.maps[id] ??= {}
    }
    for (const prop of props) dest[prop] = map[prop]
    pack.data = compose([...pack.bases, doc.data])
  }
  const left = el('aside', { className: 'palette' })
  left.append(row(label('地图列表'), box('spacer'), button('＋', newMap, 'mini', '新建地图')))
  for (const key of mapKeys()) {
    const m = key === 'main' ? pack.data : pack.data.maps[key]
    left.append(
      button(
        [
          icon(0),
          el('span', {}, m.title || key),
          el('small', {}, m.tiles[0].length + ' × ' + m.tiles.length),
        ],
        () => {
          chooseMap(key)
          render()
        },
        'mapname ' + active(key === id),
        key,
      ),
    )
  }
  if (!map.dynamic && ui.tool === 'paint')
    left.append(note('绘制后整张地图将切换为逐格地形，可撤销。'))
  left.append(
    label('地形笔刷'),
    box(
      'brushes',
      [
        ['.', '草地', 'grass'],
        ['=', '小径', 'path'],
        ['~', '水域', 'water'],
        [' ', '空地', 'void'],
      ].map(([tile, name, cl]) =>
        button(
          [box('sample ' + cl), name],
          () => {
            ui.tile = tile
            ui.tool = 'paint'
            render()
          },
          active(ui.tool === 'paint' && ui.tile === tile),
        ),
      ),
    ),
  )
  function palette(items) {
    return box(
      'thumbs',
      items.map(([key, title, def]) =>
        button(
          [thumbnail(pack, def.sprite), el('span', {}, title)],
          () => {
            ui.brush = def
            ui.tool = 'place'
            ui.selected = ui.cell = null
            render()
          },
          active(ui.tool === 'place' && key === (ui.brush?.def || ui.brush?.sprite)),
          title,
        ),
      ),
    )
  }
  const defs = pack.data.definitions
  if (keys(defs).length)
    left.append(
      label('物件定义'),
      palette(keys(defs).map((k) => [k, defs[k].title || k, { def: k, sprite: defs[k].sprite }])),
    )
  const names = {
    pine: '松树',
    star: '星屑',
    shrine: '星灯',
    maple: '枫树',
    bush: '灌木',
    bakery: '面包房',
    cottage: '小屋',
    fence: '栅栏',
    lamp: '路灯',
    rabbit: '露露',
    scout: '猫咪星使',
    ...pack.data.outfits,
    lit: '亮灯',
    vane: '风向标',
  }
  left.append(
    row(
      label('图集素材'),
      box('spacer'),
      button('导入', () => editTab('resources'), 'link'),
    ),
    palette(sprites().map((k) => [k, names[k] || k, { sprite: k }])),
  )
  const coords = el('span', { className: 'mono' }, 'X  —    Y  —')
  const percent = button(
    Math.round(ui.zoom * 100) + '%',
    () => {
      ui.zoom = 1
      ui.panX = ui.panY = 0
      render()
    },
    '',
    '重置视野',
  )
  const canvas = el('canvas', { id: 'board', className: ui.tool })
  const tools = {
    select: '选择',
    pan: '平移',
    paint: '绘制',
    erase: '擦除',
    spawn: '出生点',
    portal: '切换点',
  }
  const top = box(
    'toolbar',
    keys(tools).map((key) =>
      button(
        tools[key],
        () => {
          ui.tool = key
          render()
        },
        active(ui.tool === key),
      ),
    ),
    box('spacer'),
    button(
      '网格',
      () => {
        ui.grid = !ui.grid
        render()
      },
      active(ui.grid),
    ),
  )
  const hints = {
    select: '点击物件或格子查看属性',
    place: '点击放置 · ' + (ui.brush?.def || ui.brush?.sprite),
    paint: '按住拖动绘制地形',
    erase: '点击移除物件或出口',
    portal: '选择出口所在格',
    spawn: '点击设置玩家出生点',
    pan: '按住拖动地图',
  }
  const stage = box(
    'stage',
    top,
    canvas,
    box('bottom', coords, box('spacer'), el('span', {}, hints[ui.tool]), box('spacer'), percent),
  )
  const right = el('aside', { className: 'inspector' })
  const change = () => write('entities')
  const actor = map.entities?.find((e) => e.id === ui.selected)
  const portal = map.portals?.find((p) => ui.cell && p.x === ui.cell.x && p.y === ui.cell.y)
  const pos = (e, fn) => row(field(e, 'x', 'X', 'number', fn), field(e, 'y', 'Y', 'number', fn))
  if (actor) {
    const def = defs?.[actor.def]
    right.append(
      label('物件属性'),
      row(thumbnail(pack, actor.sprite || def?.sprite), el('strong', {}, actor.id)),
      pos(actor, change),
      field(actor, 'id', '实例 ID', 'text', change),
    )
    if (def)
      right.append(
        button(
          '编辑定义 · ' + actor.def,
          () => {
            ui.ids.definitions = actor.def
            editTab('definitions')
          },
          'link',
        ),
      )
    right.append(
      field(actor, 'sprite', '图像', options(sprites()), change),
      field(actor, 'facing', '朝向 0 – 7', 'number', change),
      field(actor, 'prompt', '交互提示', 'text', change),
      field(actor, 'marker', '头顶标记', 'text', change),
    )
    actor.solid ??= def?.solid ?? true
    right.append(
      field(actor, 'solid', '阻挡移动', 'check', change),
      label('互动覆盖'),
      ...links(actor, change),
      button(
        '移除物件',
        () =>
          modify(() => {
            map.entities.splice(map.entities.indexOf(actor), 1)
            change()
            ui.selected = null
          }),
        'danger',
      ),
    )
  } else if (portal) {
    const commit = () => write('portals')
    right.append(
      label('地图切换点'),
      pos(portal, commit),
      field(portal, 'to', '目标地图', mapKeys(), commit),
      row(
        field(portal, 'tx', '落点 X', 'number', commit),
        field(portal, 'ty', '落点 Y', 'number', commit),
      ),
      note('玩家踩到此格后自动传送。落点必须可以通行。'),
      button(
        '移除切换点',
        () =>
          modify(() => {
            map.portals.splice(map.portals.indexOf(portal), 1)
            commit()
          }),
        'danger',
      ),
    )
  } else {
    map.audio ??= {}
    map.player ??= {}
    map.player.sprite ??= pack.data.player.sprite
    const spawn = () => write('player')
    right.append(
      label('地图属性'),
      box('identity', icon(0), el('strong', {}, map.title || id), el('small', {}, id)),
      field(map, 'title', '地图名称', 'text', () => write('title')),
      row(
        el('label', {}, '宽度', box('value', map.tiles[0].length)),
        el('label', {}, '高度', box('value', map.tiles.length)),
      ),
      field(map.audio, 'music', '背景音乐', songs(), () => write('audio')),
      label('玩家出生点'),
      pos(map.player, spawn),
      field(
        map.player,
        'sprite',
        '角色图像',
        sprites().map((k) => [k, pack.data.outfits?.[k] || k]),
        spawn,
      ),
      label('场景内容'),
    )
    const jump = select(
      [
        ['', '选择物件 · ' + (map.entities?.length ?? 0)],
        ...(map.entities ?? []).map((e) => [e.id, e.id + '  (' + e.x + ', ' + e.y + ')']),
      ],
      '',
      (k) => {
        ui.selected = k
        ui.tool = 'select'
        render()
      },
    )
    right.append(
      jump,
      note('切换点  ' + (map.portals?.length ?? 0) + '　·　图集  ' + sprites().length),
    )
    if (ui.cell)
      right.append(
        button('在此格添加触发器', () =>
          newEntry('triggers', { map: id, when: 'enter', ...ui.cell }),
        ),
      )
    if (id !== 'main')
      right.append(
        button(
          '移除地图',
          () => {
            if (
              mapKeys().some(
                (k) => k !== id && mapData(pack.data, k).portals.some((p) => p.to === id),
              )
            )
              return toast('请先移除指向此地图的切换点')
            if (!confirm('移除地图 ' + id + '？')) return
            modify(() => {
              doc.data.maps ??= {}
              if (pack.bases.some((b) => b.maps?.[id])) doc.data.maps[id] = null
              else delete doc.data.maps[id]
              if (doc.data.startMap === id) doc.data.startMap = 'main'
              chooseMap('main')
            })
          },
          'danger',
        ),
      )
    right.append(note('滚轮缩放，中键平移。选择素材后点击放置，按 Esc 退出工具。'))
  }
  let painting = false
  function point(p, hit, continuous) {
    if (continuous) {
      if (map.tiles[p.y][p.x] === ui.tile) return
      if (!painting) {
        mark()
        painting = true
      }
      const line = map.tiles[p.y]
      map.tiles[p.y] = line.slice(0, p.x) + ui.tile + line.slice(p.x + 1)
      map.dynamic = true
      map.waterfalls = []
      write('tiles', 'dynamic', 'waterfalls')
      status()
      return
    }
    const obj =
      map.entities?.find((e) => e.id === hit) ??
      map.entities?.find((e) => e.x === p?.x && e.y === p?.y)
    const gate = map.portals?.find((g) => g.x === p?.x && g.y === p?.y)
    ui.cell = p
    ui.selected = null
    if (ui.tool === 'select') {
      ui.selected = obj?.id
    } else if (ui.tool === 'erase') {
      if (obj || gate) {
        mark()
        if (obj) {
          map.entities.splice(map.entities.indexOf(obj), 1)
          change()
        } else {
          map.portals.splice(map.portals.indexOf(gate), 1)
          write('portals')
        }
      }
    } else if (!p) return
    else if (ui.tool === 'spawn') {
      mark()
      Object.assign(map.player, p)
      write('player')
    } else if (ui.tool === 'portal' && !gate) {
      const to = mapKeys().find((k) => k !== id) ?? 'main'
      const dest = mapData(pack.data, to).player
      mark()
      map.portals ??= []
      map.portals.push({ ...p, to, tx: dest.x, ty: dest.y })
      write('portals')
    } else if (ui.tool === 'place') {
      mark()
      map.entities ??= []
      const { sprite, def } = ui.brush
      let n = 1
      while (map.entities.some((e) => e.id === (def || sprite) + n)) n++
      ui.selected = (def || sprite) + n
      map.entities.push({ id: ui.selected, ...p, ...(def ? { def } : { sprite }) })
      change()
    }
    render()
  }
  const scroll = $('work').querySelector('.palette')?.scrollTop ?? 0
  $('work').replaceChildren(left, stage, right)
  left.scrollTop = scroll
  board = surface(canvas, {
    pack,
    ui,
    read,
    point,
    percent,
    coords,
    finish: () => {
      painting = false
    },
  })
}

const defaults = {
  definitions: () => ({ type: 'object', sprite: sprites()[0], solid: true }),
  events: () => ({}),
  triggers: () => ({ map: ui.map, when: 'interact' }),
  quests: () => ({ steps: [{ text: '', event: '' }] }),
  dialogues: () => ({ lines: [''] }),
  strings: () => ({ zh: '', en: '' }),
}
function newEntry(key, values = {}) {
  ask('新建' + tabs[key], [idField], ({ id }) => {
    unique(id, keys(pack.data[key]))
    modify(() => {
      doc.data[key] ??= {}
      doc.data[key][id] = { ...defaults[key](), ...values }
      ui.ids[key] = id
      ui.tab = key
    })
  })
}
function sequence(obj) {
  const list = box('steps')
  obj.steps.forEach((step, i) => {
    const shift = (n) =>
      modify(() => {
        obj.steps.splice(i, 1)
        obj.steps.splice(i + n, 0, step)
      })
    list.append(
      box(
        'step',
        row(
          el('b', {}, '步骤 ' + (i + 1)),
          box('spacer'),
          i > 0 && button('↑', () => shift(-1)),
          i < obj.steps.length - 1 && button('↓', () => shift(1)),
          button('移除', () => modify(() => obj.steps.splice(i, 1))),
        ),
        field(step, 'text', '当前目标'),
        field(step, 'event', '完成事件', refs('events')),
      ),
    )
  })
  list.append(button('＋ 添加步骤', () => modify(() => obj.steps.push({ text: '', event: '' }))))
  return list
}
function fields(key, o) {
  const f = (...args) => field(o, ...args)
  switch (key) {
    case 'definitions':
      return [
        row(
          f('title', '名称'),
          f('type', '类别', [
            ['item', '物品'],
            ['npc', 'NPC'],
            ['building', '建筑'],
            ['object', '其他物件'],
          ]),
        ),
        row(f('sprite', '图像', sprites()), f('facing', '朝向', 'number')),
        f('solid', '阻挡移动', 'check'),
        row(f('prompt', '互动提示'), f('marker', '头顶标记')),
        label('互动与音频'),
        box('cols', links(o)),
      ]
    case 'events':
      return [
        f('text', '提示文本', 'long'),
        row(f('dialogue', '对话', refs('dialogues')), f('sound', '音效', sounds())),
        row(f('condition', '需要的标记'), f('flag', '设置标记')),
        row(f('item', '背包物品', refs('definitions')), f('amount', '数量变化', 'number')),
        f('once', '只执行一次', 'check'),
        note('任务步骤监听事件 ID。复杂效果可在脚本的 onEvent 中处理。'),
      ]
    case 'triggers':
      return [
        row(
          f('map', '地图', mapKeys()),
          f('when', '触发时机', [
            ['start', '进入地图'],
            ['enter', '踩到格子'],
            ['interact', '交互物件'],
          ]),
        ),
        row(f('x', '格子 X', 'number'), f('y', '格子 Y', 'number')),
        f('target', '交互目标 · 实例 ID（留空匹配全部）'),
        row(f('flag', '需要的标记'), f('event', '执行事件', refs('events'))),
        note('踩格事件只使用 X / Y，互动事件只使用目标 ID。'),
      ]
    case 'quests':
      return [f('title', '任务名'), f('done', '完成提示'), label('按顺序完成以下步骤'), sequence(o)]
    case 'dialogues':
      return [
        f('speaker', '说话人'),
        f('lines', '对话内容 · 每行一句', 'lines'),
        note('可直接写入文本或引用 @字符串ID。'),
      ]
    case 'strings':
      return [
        row(
          button('＋ 添加语言', () =>
            ask(
              '添加语言',
              [['lang', '语言代码', 'ja', { required: true, pattern: '[a-zA-Z0-9_\\-]+' }]],
              ({ lang }) => {
                unique(lang, keys(o))
                modify(() => (o[lang] = ''))
              },
            ),
          ),
          select([...new Set(['zh', 'en', ...keys(o)])], ui.lang, (v) => {
            ui.lang = v
            render()
          }),
        ),
        ...keys(o).map((k) => f(k, '语言 · ' + k, 'long')),
        button('预览翻译', () => toast(translate(pack.data, ui.lang, '@' + ui.ids.strings))),
        note('在名称、提示或对话中输入 @' + ui.ids.strings + ' 即可使用。'),
      ]
  }
}
function listPage() {
  const key = ui.tab
  const items = pack.data[key] ?? {}
  const current = keys(items).includes(ui.ids[key]) ? ui.ids[key] : keys(items)[0]
  ui.ids[key] = current
  const create = () => newEntry(key)
  const list = el(
    'aside',
    {},
    row(label(tabs[key] + '列表'), box('spacer'), button('＋', create, 'mini', '新建' + tabs[key])),
  )
  for (const id of keys(items)) {
    list.append(
      button(
        [
          el('span', {}, items[id].title || items[id].speaker || items[id].zh || id),
          el('small', {}, id),
        ],
        () => {
          ui.ids[key] = id
          render()
        },
        'record ' + active(current === id),
      ),
    )
  }
  const pane = box('pane')
  if (!current)
    pane.append(
      el('h2', {}, '尚未定义' + tabs[key]),
      note('已有脚本和地图中的实例会保留。可在此添加复用的定义。'),
      button('＋ 新建' + tabs[key], create, 'primary'),
    )
  else {
    const local = doc.data[key]?.[current]
    const inherited = pack.bases.some((m) => m[key]?.[current])
    const action = local
      ? button(
          inherited ? '还原继承' : '删除',
          () => {
            if (confirm('移除本地定义 ' + current + '？'))
              modify(() => delete doc.data[key][current])
          },
          'danger',
        )
      : button(
          '覆盖此定义',
          () =>
            modify(() => {
              doc.data[key] ??= {}
              doc.data[key][current] = structuredClone(items[current])
            }),
          'primary',
        )
    pane.append(row(el('h2', {}, tabs[key] + '  /  ' + current), box('spacer'), action))
    const group = el('fieldset', { disabled: !local }, fields(key, local || items[current]))
    pane.append(group)
  }
  $('work').replaceChildren(list, box('scroll', pane))
}
async function importFile(file, kind, id) {
  if (file.size > 32 * 1024 * 1024) throw Error('单个文件不能超过 32 MB')
  const ext = file.name.split('.').pop().toLowerCase()
  if (!(kind === 'image' ? ['png', 'webp', 'jpg', 'jpeg'] : ['wav', 'mp3', 'ogg']).includes(ext))
    throw Error('不支持的文件格式')
  const url = await new Promise((ok, fail) => {
    const reader = new FileReader()
    reader.onerror = () => fail(reader.error)
    reader.onload = () => ok(reader.result)
    reader.readAsDataURL(file)
  })
  if (kind === 'image') {
    const img = new Image()
    img.src = url
    await img.decode()
  }
  const name = 'res_' + id + '.' + ext
  mark()
  doc.files[name] = url.split(',')[1]
  doc.imports[name] = url
  doc.data.resources ??= {}
  doc.data.resources[id] = { kind, file: name }
  await reload()
}
// Read-only contact sheet. The preview goes through the same projection,
// sampler, expression layers and buffer release as the wardrobe.
function inspectActor(available, initial) {
  const modal = $('modal')
  const { data, sprites, atlas, urls } = pack
  const image = new Image()
  const source = urls[data.portraits?.file]
  const original = el('canvas', { className: 'model-reference' })
  const face = el('canvas', { width: 648, height: 648, className: 'model-face' })
  const body = el('canvas', { width: 480, height: 800, className: 'model-body' })
  const comparison = box('model-views')
  const panel = (title, canvas) =>
    el('figure', {}, box('model-image', canvas), el('figcaption', {}, title))
  const reference = panel('对白立绘', original)
  const detail = panel('面部特写', face)
  const full = panel('全身与道具', body)
  const actions = box('row')
  const model = select(available, initial, choose)
  const info = note('')
  const field = (title, input) => el('label', {}, title, input)
  const directionNames = ['正面', '右前', '右侧', '右后', '背面', '左后', '左侧', '左前']
  const expressions = {
    default: '默认',
    calm: '平静',
    smile: '微笑',
    surprised: '惊讶',
    cold: '冷淡',
    worried: '担心',
    firm: '坚定',
    wink: '眨单眼',
    sad: '难过',
    laugh: '大笑',
    pout: '撅嘴',
    tease: '打趣',
    nervous: '紧张',
    serious: '严肃',
    half: '半闭眼',
    blink: '闭眼',
  }
  let request = 0
  async function choose(key) {
    const ticket = ++request
    const f = atlas[key]
    const a = f.detail
    const actor = actorPreview(sprites, f)
    const options = (count, names) =>
      Array.from({ length: count }, (_, i) => [String(i), names[i] ?? String(i + 1)])
    const facing = select(
      options(f.directions, f.directions === 8 ? directionNames : ['固定']),
      f.directions === 8 ? '1' : '0',
      draw,
    )
    const pose = select(
      options(f.poses, f.poses === 1 ? ['固定'] : ['站立', '迈步 1', '迈步 2']),
      '0',
      draw,
    )
    const moods = actor.expressions.length ? actor.expressions : ['default']
    const cast = data.portraits?.cast?.[a.speaker]
    const expression = select(
      moods.map((m) => [m, Object.hasOwn(expressions, m) ? expressions[m] : m]),
      moods.includes(cast?.faces?.[0]) ? cast.faces[0] : moods[0],
      draw,
    )
    facing.disabled = f.directions === 1
    pose.disabled = f.poses === 1
    expression.disabled = moods.length === 1
    actions.replaceChildren(
      field('人物造型', model),
      field('朝向', facing),
      field('姿势', pose),
      field('表情', expression),
    )
    comparison.replaceChildren(reference, detail, full)
    detail.hidden = !actor.expressions.length
    reference.hidden = true
    info.textContent = a.head ? a.file + '  +  ' + a.head : a.file
    // Use the shortest silhouette sharing this head. Raised props can
    // reach well above the hair, but must not move the portrait framing.
    const top = a.head
      ? f.foot -
        Math.min(
          ...Object.values(atlas)
            .filter((item) => item.detail?.head === a.head)
            .map((item) => item.foot - item.top),
        )
      : f.top
    function draw() {
      if (!modal.open || request !== ticket) return
      const d = Number(facing.value)
      const p = Number(pose.value)
      function paint(canvas, cx, y, width, height) {
        const ctx = canvas.getContext('2d')
        ctx.resetTransform()
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        const scale = Math.min(canvas.width / width, canvas.height / height)
        const clip = {
          x: cx - canvas.width / (2 * scale),
          y: y + (height - canvas.height / scale) / 2,
          w: canvas.width / scale,
          h: canvas.height / scale,
        }
        ctx.scale(scale, scale)
        drawSprite(
          ctx,
          sprites,
          f.x + d * f.width,
          f.y + p * f.height,
          f.width,
          f.height,
          -clip.x,
          -clip.y,
          expression.value,
          clip,
        )
      }
      paint(
        body,
        (a.left + a.width / 2) / a.scale,
        a.top / a.scale - 2,
        a.width / a.scale + 4,
        a.height / a.scale + 4,
      )
      if (!detail.hidden) {
        const width = Math.max(31, (f.foot - top) * 0.37)
        paint(face, f.width / 2, top - 1.25, width, width)
      }
      const portrait =
        cast?.faces && portraitFor(data, { speaker: a.speaker, face: expression.value })
      reference.hidden = !portrait || !image.naturalWidth
      if (!reference.hidden) {
        const { row, col, columns, rows } = portrait
        const w = image.naturalWidth / columns,
          h = image.naturalHeight / rows
        original.width = Math.round(w)
        original.height = Math.round(h)
        original
          .getContext('2d')
          .drawImage(image, col * w, row * h, w, h, 0, 0, original.width, original.height)
        reference.querySelector('figcaption').textContent = cast.faces.includes(expression.value)
          ? '对白立绘'
          : '参考立绘 · 默认'
      }
    }
    image.onload = draw
    try {
      await actor.prepare()
      draw()
    } catch (e) {
      if (ticket === request) info.textContent = e.message
    }
  }
  modal.className = 'actor-preview'
  modal.setAttribute('aria-label', '人物预览')
  modal.replaceChildren(
    row(
      el('h2', {}, '人物预览'),
      box('spacer'),
      button('关闭', () => modal.close()),
    ),
    actions,
    comparison,
    info,
  )
  modal.addEventListener(
    'close',
    () => {
      request++
      image.onload = null
      for (const canvas of [original, face, body]) canvas.width = canvas.height = 1
      modal.className = ''
      modal.removeAttribute('aria-label')
      modal.replaceChildren()
    },
    { once: true },
  )
  modal.showModal()
  choose(initial)
  if (source) image.src = source
}

function resourcesPage() {
  const models = sprites().filter((k) => actorPreview(pack.sprites, pack.atlas[k]))
  const available = models.map((key) => {
    const name = pack.atlas[key].detail.speaker
    const title = pack.data.outfits?.[key]
    return [
      key,
      [name, title && translate(pack.data, ui.lang, title), key].filter(Boolean).join(' · '),
    ]
  })
  const hero = pack.data.player?.sprite
  const file = el('input', { type: 'file', accept: '.png,.webp,.jpg,.jpeg,.wav,.mp3,.ogg' })
  const pane = box(
    'pane',
    row(
      el('h2', {}, '资源库'),
      box('spacer'),
      models.length > 0 &&
        button(
          '人物预览',
          () => inspectActor(available, models.includes(hero) ? hero : models[0]),
          'active',
        ),
    ),
    note('图片使用 PNG / WebP / JPEG，音乐与音效使用 MP3 / WAV / OGG。相同 ID 可以替换继承资源。'),
  )
  const id = el('input', { placeholder: '资源 ID' })
  let kind = 'image'
  const kinds = select(
    [
      ['image', '图片'],
      ['music', '背景音乐'],
      ['sound', '音效'],
    ],
    kind,
    (v) => (kind = v),
  )
  file.onchange = () => {
    const name = file.files[0]?.name ?? ''
    id.value = name
      .split('.')[0]
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
    kinds.value = kind = /\.wav$/i.test(name)
      ? 'sound'
      : /\.(ogg|mp3)$/i.test(name)
        ? 'music'
        : 'image'
  }
  pane.append(
    file,
    row(
      kinds,
      id,
      button(
        '导入资源',
        () => {
          if (
            !file.files[0] ||
            !/^[a-z0-9][a-z0-9_-]{0,60}$/.test(id.value) ||
            ['constructor', 'prototype'].includes(id.value)
          )
            return toast('请选择文件并输入小写英文、数字组成的 ID')
          if (pack.data.resources?.[id.value] && !confirm('替换此资源？')) return
          return importFile(file.files[0], kind, id.value)
        },
        'primary',
      ),
    ),
    label('自定义资源'),
  )
  const used = new Set()
  for (const [k, r] of Object.entries(pack.data.resources ?? {})) {
    used.add(r.file)
    const local = doc.data.resources?.[k]
    pane.append(
      row(
        r.kind === 'image'
          ? thumbnail(pack, k)
          : el('audio', { controls: true, src: pack.urls[r.file], preload: 'none' }),
        k,
        el('small', {}, r.kind),
        box('spacer'),
        local &&
          button('移除引用', () => {
            mark()
            delete doc.data.resources[k]
            reload()
          }),
      ),
    )
  }
  pane.append(
    label('可用图像'),
    box(
      'library',
      sprites().map((k) =>
        models.includes(k)
          ? button(
              [thumbnail(pack, k, 80), el('span', {}, k)],
              () => inspectActor(available, k),
              'preview model-tile',
              '预览人物 · ' + k,
            )
          : box('preview', thumbnail(pack, k, 80), k),
      ),
    ),
    label('音频文件'),
  )
  for (const [name, url] of Object.entries(pack.urls))
    if (!used.has(name) && /\.(mp3|ogg|wav)$/.test(name))
      pane.append(row(el('audio', { controls: true, src: url, preload: 'none' }), name))
  $('work').replaceChildren(box('scroll', pane))
}
function codePage() {
  const src = field(doc, 'code', 'index.mjs', 'code')
  $('work').replaceChildren(
    box(
      'source',
      row(
        el('h2', {}, 'MOD 脚本'),
        box('spacer'),
        note('保存时检查 JavaScript 语法  ·  仅运行可信代码'),
      ),
      src,
    ),
  )
}
function projectPage() {
  const d = doc.data
  const pane = box(
    'pane',
    el('h2', {}, '工程设置'),
    row(field(d, 'title', '名称'), field(d, 'subtitle', '副标题')),
    field(d, 'description', '简介', 'long'),
    row(
      field(d, 'startMap', '初始地图', mapKeys()),
      field(d, 'mode', '规则', [
        ['', '沿用脚本规则'],
        ['story', '数据驱动剧情'],
      ]),
    ),
    label('依赖 MOD'),
  )
  const deps = d.requires ?? []
  const choices = new Set([...deps, ...info.mods.map((m) => m.id)])
  choices.delete(d.id)
  for (const key of choices) {
    const i = deps.indexOf(key)
    const move = (n) => {
      mark()
      deps.splice(i, 1)
      deps.splice(i + n, 0, key)
      reload()
    }
    pane.append(
      row(
        el(
          'label',
          { className: 'check' },
          el('input', {
            type: 'checkbox',
            checked: i >= 0,
            onchange: (e) => {
              mark()
              d.requires = e.target.checked ? [...deps, key] : deps.filter((k) => k !== key)
              reload()
            },
          }),
          '@lilarpg/' + key,
        ),
        i >= 0 && el('small', {}, '优先级 ' + (i + 1)),
        i > 0 && button('↑', () => move(-1)),
        i >= 0 && i < deps.length - 1 && button('↓', () => move(1)),
      ),
    )
  }
  const raw = el('textarea', {
    className: 'raw',
    spellcheck: false,
    value: JSON.stringify(d, null, 2),
    oninput: () => {
      raw.dataset.edited = '1'
    },
  })
  pane.append(
    note('按顺序加载依赖，后面的包覆盖前面的同名字段。对象逐层合并，数组整体替换，null 移除字段。'),
    label('mod.json · 高级配置'),
    note('可以编辑所有字段，包括 values、terrain 和 patch。应用后再保存。'),
    raw,
    button(
      '应用 JSON',
      () => {
        try {
          const data = JSON.parse(raw.value)
          if (data.id !== d.id || !data.title || !Array.isArray(data.requires))
            throw Error('不能更换 ID，请保留名称和依赖数组')
          orderMods([...info.mods.filter((m) => m.id !== d.id), data], data.id)
          compose([data])
          mark()
          doc.data = data
          reload()
        } catch (e) {
          toast(e.message)
        }
      },
      'primary',
    ),
  )
  $('work').replaceChildren(box('scroll', pane))
}
window.addEventListener('beforeunload', (e) => {
  if (dirty()) {
    e.preventDefault()
    e.returnValue = ''
  }
})
window.addEventListener('keydown', (e) => {
  if (!doc || pending || $('modal').open) return
  if (e.ctrlKey || e.metaKey) {
    if (e.code === 'KeyS') {
      e.preventDefault()
      save(info.development ? 'save' : 'export')
    }
    if (!e.target.matches('input,textarea')) {
      if (e.code === 'KeyZ') historyStep(undo, redo)
      if (e.code === 'KeyY') historyStep(redo, undo)
    }
  } else if (e.key === 'Escape' && ui.tab === 'map') {
    ui.tool = 'select'
    ui.selected = ui.cell = null
    render()
  }
})
try {
  info = await json('/api/packages')
  const selected =
    info.mods.find((m) => m.id === location.hash.slice(1)) ??
    info.mods.find((m) => m.id === 'starlighttown') ??
    info.mods[0]
  if (selected) await open(selected.id)
  else {
    $('bar').append('星光工坊', button('新建 MOD', newMod, 'primary'))
    $('work').replaceChildren(
      note(info.warnings.join(' ') + ' 未发现 MOD，可新建工程后导入角色图像。'),
    )
  }
} catch (e) {
  $('work').textContent = e.message
}
