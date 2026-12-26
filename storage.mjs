import { readdir, readFile, writeFile, mkdir, rename, copyFile, lstat, rm } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

async function checkPath(path) {
  const stat = await lstat(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (stat?.isSymbolicLink()) throw Error('不能写入符号链接')
  return stat
}
export async function revision(dir) {
  const files = await Promise.all(
    ['mod.json', 'index.mjs', 'package.json'].map((n) => checkPath(join(dir, n))),
  )
  const assets = join(dir, 'assets')
  const media = (await checkPath(assets)) ? await readdir(assets, { withFileTypes: true }) : []
  const names = media.filter((f) => f.isFile()).map((f) => f.name)
  for (const d of media.filter((f) => f.isDirectory())) {
    const entries = await readdir(join(assets, d.name), { withFileTypes: true })
    for (const f of entries) if (f.isFile()) names.push(d.name + '/' + f.name)
  }
  names.sort()
  const stats = await Promise.all(names.map((n) => checkPath(join(assets, n))))
  return JSON.stringify([names, ...[...files, ...stats].map((s) => (s ? [s.size, s.mtimeMs] : null))])
}
const busy = new Set()
export async function saveProject(request, host) {
  const { root, runtime, info, packages, idPattern, assetPattern } = host
  const { data, code, files = {}, mode, revision: expected } = request
  const id = data?.id
  if (
    typeof id !== 'string' ||
    !idPattern.test(id) ||
    ['rpgweb', 'rpgeditor', 'rpgengine', 'rpgview', 'constructor', 'prototype'].includes(id)
  )
    throw Error('MOD ID 无效')
  if (!['save', 'export'].includes(mode) || (mode === 'save' && !info.development))
    throw Error('仅开发模式可覆盖源码')
  if (
    !data.title ||
    typeof code !== 'string' ||
    !Array.isArray(data.requires ?? []) ||
    !(data.requires ?? []).every((n) => typeof n === 'string' && idPattern.test(n) && n !== id)
  )
    throw Error('标题、脚本或依赖无效')
  const view = packages.get('rpgview')
  if (view) {
    const { orderMods, compose, mapData } = await import(
      pathToFileURL(join(view.folder, 'packages.mjs')).href
    )
    const layers = orderMods([...info.mods.filter((m) => m.id !== id), data], id)
    const resolved = compose(
      await Promise.all(
        layers.map(async (m) =>
          m.id === id
            ? data
            : JSON.parse(await readFile(join(packages.get(m.id).folder, 'mod.json'), 'utf8')),
        ),
      ),
    )
    if (resolved.id !== id) throw Error('不能通过覆盖配置更改 MOD ID')
    const maps = new Map(
      ['main', ...Object.keys(resolved.maps ?? {})].map((k) => [k, mapData(resolved, k)]),
    )
    if (!maps.has(resolved.startMap || 'main')) throw Error('初始地图不存在')
    for (const [key, item] of Object.entries(resolved.items ?? {})) {
      const notes = item.descriptionNotes
      if (notes === undefined) continue
      if (
        !Array.isArray(notes) ||
        notes.some(
          (note) =>
            typeof note?.flag !== 'string' ||
            !note.flag.trim() ||
            typeof note.text !== 'string' ||
            !note.text.trim(),
        )
      )
        throw Error(key + ' · 物品描述需要剧情标记和文字')
    }
    for (const [name, cues] of Object.entries(resolved.sequences ?? {})) {
      for (const [index, cue] of cues.entries()) {
        if (cue.entrances !== undefined) {
          const times = cue.entrances
          if (!cue.walk || !Number.isFinite(cue.ms) || cue.ms <= 0 ||
            !times || Array.isArray(times) || typeof times !== 'object' ||
            Object.entries(times).some(([id, delay]) => {
              const move = cue.actors?.[id] ?? (cue.actor === id ? cue.set : null)
              return id === 'player' || !Number.isFinite(delay) || delay < 0 || delay >= cue.ms ||
                !Number.isFinite(move?.x) || !Number.isFinite(move?.y) || move.active === false ||
                ![...maps.values()].some((map) => map.entities.some((e) => e.id === id))
            }))
            throw Error(name + ' · 第 ' + (index + 1) + ' 条入场须指定走动的出场角色，延迟须在演出时长内')
        }
        if (cue.trail !== undefined) {
          const ray = cue.trail
          if (
            !ray?.to ||
            ![...maps.values()].some((map) => map.entities.some((e) => e.id === ray.to)) ||
            !(cue.ms > 0) ||
            !/^#[0-9a-f]{6}$/i.test(ray.color) ||
            (ray.spread !== undefined && !(Number.isFinite(ray.spread) && ray.spread >= 0)) ||
            (ray.length !== undefined && !(Number.isFinite(ray.length) && ray.length > 0))
          ) throw Error(name + ' · 第 ' + (index + 1) + ' 条光迹需要有效目标、时长、颜色与尺寸')
        }
        if (cue.nextEvent !== undefined &&
          (cue.next || cue.travel || !resolved.sequences?.[resolved.events?.[cue.nextEvent]?.sequence]?.length))
          throw Error(name + ' · 第 ' + (index + 1) + ' 条续接事件须指向剧情，且不能同时续接段落或切图')
        if (cue.next !== undefined && (!resolved.sequences[cue.next]?.length || cue.travel))
          throw Error(name + ' · 第 ' + (index + 1) + ' 条续接段落无效或与切图冲突')
        if (cue.closeup !== undefined) {
          const shot = resolved.closeups?.[cue.closeup]
          const image = (s) => typeof s === 'string' && /\.(png|webp|jpe?g)$/i.test(s)
          if (!shot || typeof cue.closeup !== 'string' || cue.device || cue.style === 'paper' ||
            (shot.image
              ? !image(shot.image) || !Object.values(shot.outfits ?? {}).every(image)
              : typeof shot.text !== 'string' || !shot.text.trim()))
            throw Error(name + ' · 第 ' + (index + 1) + ' 条特写需要有效图片或文稿，请与设备和整页试卷分开')
        }
        if (cue.reaction === undefined) continue
        if (
          typeof cue.reaction !== 'string' ||
          !cue.reaction.trim() ||
          !Number.isFinite(cue.ms) ||
          cue.ms <= 0 ||
          cue.text ||
          cue.device ||
          !cue.actor ||
          (cue.actor !== 'player' &&
            ![...maps.values()].some((map) => map.entities.some((e) => e.id === cue.actor)))
        )
          throw Error(name + ' · 第 ' + (index + 1) + ' 条气泡需要角色、符号和正时长，请与对白和设备分开')
      }
    }
    for (const [name, map] of maps) {
      const inside = (m, x, y) => Number.isInteger(x) && Number.isInteger(y) && m?.tiles[y]?.[x] != null
      if (
        !Array.isArray(map.tiles) ||
        !map.tiles[0]?.length ||
        map.tiles.some((row) => typeof row !== 'string' || row.length !== map.tiles[0].length)
      )
        throw Error(name + ' · 无效地图')
      if (!inside(map, map.player.x, map.player.y)) throw Error(name + ' · 出生点超出地图范围')
      for (const layer of map.foreground ?? []) {
        if (!layer.sprite || !inside(map, layer.x, layer.y)) throw Error(name + ' · 前景图位置或图像无效')
        if (layer.fadeBehind !== undefined && typeof layer.fadeBehind !== 'boolean')
          throw Error(name + ' · 前景淡化开关须为布尔值')
      }
      for (const object of [...map.entities, ...(map.foreground ?? [])])
        if (object.sortOffset !== undefined && !Number.isFinite(object.sortOffset))
          throw Error(name + ' · ' + (object.id || object.sprite) + ' 的排序偏移量须为数字')
      for (const p of map.portals) {
        if (!inside(map, p.x, p.y) || !inside(maps.get(p.to), p.tx, p.ty))
          throw Error(name + ' · 切换点或目标位置不存在')
      }
    }
  }
  const syntax = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: code,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  })
  if (syntax.status !== 0) throw Error(syntax.stderr?.slice(0, 420) || '脚本检查失败')
  const source = packages.get(id)
  const base = mode === 'save' ? root : runtime
  const dir = join(base, 'mods', id)
  if (busy.has(dir)) throw Error('正在写入此 MOD')
  busy.add(dir)
  const stamp = randomUUID()
  let staged = false
  const stage = join(dir, '.tmp-' + stamp)
  try {
    for (const p of [base, join(base, 'mods'), dir, join(dir, 'assets')]) await checkPath(p)
    const same = source && resolve(source.folder) === resolve(dir)
    if (mode === 'save' && source && !same) throw Error('此包不在 mods 下，请导出或另建 MOD')
    if (source && !expected) throw Error('标识已存在，请更换 ID')
    if (source && expected !== (await revision(source.folder)))
      throw Error('磁盘版本已变更，请重新打开项目')
    if (!same && mode === 'save' && (await checkPath(dir))) throw Error('请勿覆盖非 MOD 目录')
    if (
      !same &&
      mode === 'export' &&
      (await checkPath(dir)) &&
      !(await checkPath(join(dir, 'mod.json')))
    )
      throw Error('运行时目录已被占用')
    const metadata = source
      ? JSON.parse(await readFile(join(source.folder, 'package.json'), 'utf8'))
      : {
          name: '@lilarpg/' + id,
          version: '0.1.0',
          type: 'module',
          exports: './index.mjs',
          lilarpg: { kind: 'mod' },
        }
    const deps = metadata.dependencies ?? {}
    for (const key of source?.mod.requires ?? [])
      if (!data.requires?.includes(key)) delete deps['@lilarpg/' + key]
    for (const key of data.requires ?? []) deps['@lilarpg/' + key] ??= '*'
    metadata.dependencies = deps
    const output = new Map([
      ['mod.json', JSON.stringify(data, null, 2) + '\n'],
      ['index.mjs', code],
      ['package.json', JSON.stringify(metadata, null, 2) + '\n'],
    ])
    for (const [name, content] of Object.entries(files)) {
      if (!assetPattern.test(name) || name.endsWith('.json') || typeof content !== 'string')
        throw Error('无效媒体文件')
      output.set('assets/' + name, Buffer.from(content, 'base64'))
    }
    if (source && !same) {
      for (const { key } of source.mod.stories)
        for (const file of ['story.json', 'index.mjs']) {
          const path = 'stories/' + key + '/' + file
          output.set(path, await readFile(join(source.folder, path)))
        }
      for (const name of source.mod.files) {
        const key = 'assets/' + name
        if (!output.has(key)) output.set(key, await readFile(join(source.folder, key)))
      }
    }
    for (const p of [runtime, join(runtime, 'backups'), join(runtime, 'backups', id)]) await checkPath(p)
    await mkdir(join(stage, 'assets'), { recursive: true })
    staged = true
    await mkdir(join(dir, 'assets'), { recursive: true })
    const backup = join(runtime, 'backups', id, stamp)
    const existing = new Set()
    for (const [name, body] of output) {
      const file = join(dir, name)
      for (const parent of [dirname(dirname(file)), dirname(file)]) await checkPath(parent)
      await mkdir(dirname(file), { recursive: true })
      await mkdir(dirname(join(stage, name)), { recursive: true })
      await writeFile(join(stage, name), body)
      if (await checkPath(file)) {
        await mkdir(dirname(join(backup, name)), { recursive: true })
        await copyFile(file, join(backup, name))
        existing.add(name)
      }
    }
    const done = []
    try {
      for (const name of [...output.keys()].reverse()) {
        await rename(join(stage, name), join(dir, name))
        done.push(name)
      }
    } catch (e) {
      for (const name of done) {
        if (existing.has(name)) await copyFile(join(backup, name), join(dir, name))
        else await rm(join(dir, name))
      }
      throw e
    }
    return { revision: await revision(dir), path: dir }
  } finally {
    busy.delete(dir)
    if (staged) await rm(stage, { recursive: true, force: true })
  }
}
