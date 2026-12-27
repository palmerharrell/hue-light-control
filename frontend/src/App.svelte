<script>
  import { onMount } from 'svelte'
  import ClassicTheme from './ClassicTheme.svelte'
  import ColorBulbsControl from './ColorBulbsControl.svelte'
  import LightCard from './LightCard.svelte'
  import SceneCard from './SceneCard.svelte'
  import ZoneBrightnessSlider from './ZoneBrightnessSlider.svelte'
  import CreateSceneForm from './CreateSceneForm.svelte'
  import AddFavoriteForm from './AddFavoriteForm.svelte'
  import ImportThemeForm from './ImportThemeForm.svelte'
  import { deleteJson, fetchJson, postJson, putJson } from './api.js'
  import { randomSimilarColor } from './color.js'
  import { applyTheme, builtInThemes, DEFAULT_THEME_ID } from './themes.js'

  let lights = $state([])
  let lightsLoading = $state(true)
  let lightsError = $state(null)

  let scenes = $state([])
  let scenesLoading = $state(true)
  let scenesError = $state(null)

  let zones = $state([])
  let zonesLoading = $state(true)
  let zonesError = $state(null)

  // Favorited scene (issue #58) and light (issue #81) ids — a local UI
  // preference stored server-side (see backend/app/main.py's /api/favorites),
  // not bridge data. A load failure degrades to "no favorites" rather than
  // blocking the rest of the page, same treatment as zonesError below.
  let favoriteSceneIds = $state([])
  let favoriteLightIds = $state([])
  let favoritesError = $state(null)
  // Adding/removing writes whole id lists back to the server, so it's only
  // safe once the real saved lists have loaded — otherwise a PUT built from
  // the empty defaults would overwrite them.
  let favoritesLoaded = $state(false)

  async function loadFavorites() {
    favoritesError = null
    try {
      const favorites = await fetchJson('/api/favorites')
      // `?? []` so a response from a mismatched backend version (e.g. mid-
      // deploy) degrades to "no favorites" instead of crashing the page.
      favoriteSceneIds = favorites?.scene_ids ?? []
      favoriteLightIds = favorites?.light_ids ?? []
      favoritesLoaded = true
    } catch (err) {
      favoritesError = err.message
    }
  }

  // Persisted so the panel stays collapsed/expanded across reloads rather
  // than resetting every time the app is opened. localStorage access is
  // wrapped in try/catch since it can throw in restrictive browser
  // configurations (e.g. Safari with all cookies/storage blocked) — that
  // should just fall back to non-persisted state, not crash the app.
  function readBulbsCollapsed() {
    try {
      return localStorage.getItem('bulbsCollapsed') === 'true'
    } catch {
      return false
    }
  }

  let bulbsCollapsed = $state(readBulbsCollapsed())
  $effect(() => {
    try {
      localStorage.setItem('bulbsCollapsed', bulbsCollapsed)
    } catch {
      // Ignore — persistence is a nice-to-have, not required for the panel to work.
    }
  })

  // Theme (issue #21, replacing the warm/cool toggle from issue #20).
  // Built-in themes ship as app code (see themes.js); imported ones are
  // fetched from the backend below, same split as favorites/scenes (local
  // preference vs. bridge/app data).
  let customThemes = $state([])
  let themesError = $state(null)

  async function loadThemes() {
    themesError = null
    try {
      customThemes = await fetchJson('/api/themes')
    } catch (err) {
      themesError = err.message
    }
  }

  let allThemes = $derived([...builtInThemes, ...customThemes])

  function readThemeId() {
    try {
      return localStorage.getItem('themeId') ?? DEFAULT_THEME_ID
    } catch {
      return DEFAULT_THEME_ID
    }
  }

  let themeId = $state(readThemeId())
  // Falls back to the default theme if the persisted id no longer resolves
  // to anything — e.g. a previously-imported theme was removed elsewhere.
  let activeTheme = $derived(
    allThemes.find((t) => t.id === themeId) ?? allThemes.find((t) => t.id === DEFAULT_THEME_ID)
  )

  $effect(() => {
    if (!activeTheme) return
    applyTheme(activeTheme)
    try {
      localStorage.setItem('themeId', themeId)
    } catch {
      // Ignore — persistence is a nice-to-have, not required for the theme to apply.
    }
  })

  // Whether the "Import Theme" dialog is open (same one-dialog-at-a-time
  // shape as addFavoriteFormOpen).
  let importThemeFormOpen = $state(false)

  async function importTheme(theme) {
    const imported = await postJson('/api/themes', theme)
    customThemes = [...customThemes, imported]
    themeId = imported.id
  }

  // Only ever offered for a custom (imported) theme — see the template,
  // built-in themes have no delete control. Falls back to the default
  // theme if the one just deleted was active.
  //
  // Guarded against overlapping double-click requests and surfaces a
  // failure via themesError, same pattern as SceneCard's removeFavorite
  // (removePending/removeError) — otherwise a double-click's second DELETE
  // 404s (the first already removed it) and fails silently.
  let deletingThemeId = $state(null)

  async function deleteTheme(id) {
    if (deletingThemeId) return
    deletingThemeId = id
    themesError = null
    try {
      await deleteJson(`/api/themes/${id}`)
      customThemes = customThemes.filter((t) => t.id !== id)
      if (themeId === id) themeId = DEFAULT_THEME_ID
    } catch (err) {
      themesError = err.message
    } finally {
      deletingThemeId = null
    }
  }

  async function loadLights() {
    lightsLoading = true
    lightsError = null
    try {
      lights = await fetchJson('/api/lights')
    } catch (err) {
      lightsError = err.message
    } finally {
      lightsLoading = false
    }
  }

  // Same fetch as loadLights, but silent (no loading-state flicker in the
  // Bulbs section) — used after a scene activation, since that changes
  // multiple lights at once on the bridge and the local `lights` array
  // otherwise has no way to know. Scene cards derive their on/off and
  // brightness display from this same `lights` array (see SceneCard), so
  // this is also what keeps a scene's shown brightness from going stale
  // after another scene (or a manual brightness override) changes its
  // lights out from under it.
  //
  // Merges into the existing light objects in place rather than replacing
  // `lights` wholesale: toggleLight/setLightBrightness capture a specific
  // light object by reference and mutate it on PUT failure to revert/report
  // an error. If this ran concurrently with one of those and swapped in
  // fresh objects, a failure arriving afterward would mutate a now-detached
  // object — invisible to the UI, silently swallowing the revert/error.
  async function refreshLights() {
    try {
      const fresh = await fetchJson('/api/lights')
      const existingById = new Map(lights.map((light) => [light.id, light]))
      for (const updated of fresh) {
        const existing = existingById.get(updated.id)
        if (existing) {
          Object.assign(existing, updated)
        } else {
          lights.push(updated)
        }
      }
    } catch {
      // Leave the last-known lights in place; the existing Retry button
      // on the Bulbs section covers a genuinely failing bridge.
    }
  }

  async function loadScenes() {
    scenesLoading = true
    scenesError = null
    try {
      scenes = await fetchJson('/api/scenes')
    } catch (err) {
      scenesError = err.message
    } finally {
      scenesLoading = false
    }
  }

  // Same silent-refetch-and-merge shape as refreshLights, and for the same
  // reason: a scene's playing/speed (from CLIP v2's status.active, see
  // hue_client.get_scenes) can change on the bridge as a side effect of a
  // plain v1 activate — scenes authored with auto_dynamic start animating
  // immediately, with no play button involved — so activateScene needs a
  // way to resync without a loading-state flicker across the whole list.
  // Merges into existing scene objects in place, same reasoning as
  // refreshLights: playScene/stopScene/setSceneSpeed capture a specific
  // scene object by reference for their own optimistic-update-with-revert,
  // and a wholesale array replacement here could detach one mid-flight.
  async function refreshScenes() {
    try {
      const fresh = await fetchJson('/api/scenes')
      const existingById = new Map(scenes.map((scene) => [scene.id, scene]))
      for (const updated of fresh) {
        const existing = existingById.get(updated.id)
        if (existing) {
          Object.assign(existing, updated)
        } else {
          scenes.push(updated)
        }
      }
    } catch {
      // Leave the last-known scenes in place — same reasoning as refreshLights.
    }
  }

  async function loadZones() {
    zonesLoading = true
    zonesError = null
    try {
      zones = await fetchJson('/api/zones')
    } catch (err) {
      zonesError = err.message
    } finally {
      zonesLoading = false
    }
  }

  onMount(async () => {
    // Give a drifted bridge IP a chance to self-heal (see
    // backend/app/bridge_discovery.py's ensure_bridge_reachable) before the
    // panels below fire their own requests against a possibly-stale IP.
    // The result isn't used directly — failures fall back to each panel's
    // existing error + Retry UI.
    await fetchJson('/api/health').catch(() => {})
    loadLights()
    loadScenes()
    loadZones()
    loadFavorites()
    loadThemes()
  })

  // Buckets scenes under the zone they belong to. Scenes tied to a Room, an
  // Entertainment area, or no group at all (standalone LightScenes) don't
  // match any zone and land in "Other" — as does every scene if zones failed
  // to load. Every real zone is kept even with no scenes yet (isZone: true),
  // so its "New Scene" button (issue #30) has somewhere to live; "Other"
  // isn't a real zone (no per-zone create button applies to it) and is
  // dropped when empty. Favorites is not a zone — see favoriteScenes below.
  let zoneGroups = $derived.by(() => {
    const byId = new Map(
      zones.map((zone) => [
        zone.id,
        { id: zone.id, name: zone.name, lightIds: zone.light_ids, scenes: [], isZone: true },
      ])
    )
    const other = { id: 'other', name: 'Other', scenes: [], isZone: false }
    for (const scene of scenes) {
      const group = byId.get(scene.group_id) ?? other
      group.scenes.push(scene)
    }
    return [...byId.values(), other].filter((group) => group.isZone || group.scenes.length > 0)
  })

  // Favorites (issues #58, #81) is its own section above the Bulbs/Scenes
  // layout, not a zone. Both lists are the actual Light/Scene objects, in
  // favorite-id order, so every control on a favorited card still goes
  // through that item's own handlers (a scene through its real group_id) —
  // Favorites is a curated view, not a separate copy. Ids that no longer
  // resolve (item deleted on the bridge) are skipped, not shown broken.
  let favoriteScenes = $derived.by(() => {
    const byId = new Map(scenes.map((scene) => [scene.id, scene]))
    return favoriteSceneIds.map((id) => byId.get(id)).filter(Boolean)
  })

  let favoriteLights = $derived.by(() => {
    const byId = new Map(lights.map((light) => [light.id, light]))
    return favoriteLightIds.map((id) => byId.get(id)).filter(Boolean)
  })

  // What the Add to Favorites dialog offers: each real zone (plus "Other")
  // with only its not-yet-favorited scenes, and the not-yet-favorited
  // lights; empty groups dropped.
  let addFavoriteSceneGroups = $derived.by(() => {
    const favorited = new Set(favoriteSceneIds)
    return zoneGroups
      .map((group) => ({
        id: group.id,
        name: group.name,
        scenes: group.scenes.filter((scene) => !favorited.has(scene.id)),
      }))
      .filter((group) => group.scenes.length > 0)
  })

  let addFavoriteLights = $derived.by(() => {
    const favorited = new Set(favoriteLightIds)
    return lights.filter((light) => !favorited.has(light.id))
  })

  let favoritesCollapsed = $state(false)

  // Per-zone-group collapse state (issue #57), keyed by group id. Absent
  // means "use the default" (collapsed, issue #58) rather than "expanded",
  // so a group only needs an entry here once the user has actually toggled it.
  let collapsedGroupIds = $state({})

  function isGroupCollapsed(groupId) {
    return collapsedGroupIds[groupId] ?? true
  }

  function toggleGroupCollapsed(groupId) {
    collapsedGroupIds[groupId] = !isGroupCollapsed(groupId)
  }

  // Note: a bridge write can succeed here (200) for a light that's
  // temporarily unreachable — Hue queues state changes for offline Zigbee
  // devices rather than rejecting them. In that case the optimistic value
  // below sticks even though the bulb hasn't physically changed yet; it
  // reconciles on the next /api/lights refetch. Not gating the toggle on
  // reachable is intentional (see LightCard) — this staleness window is an
  // accepted tradeoff of that.
  async function toggleLight(lightId, on) {
    const light = lights.find((l) => l.id === lightId)
    if (!light) return
    const prev = light.on
    light.on = on
    light.toggleError = null
    try {
      await putJson(`/api/lights/${lightId}/state`, { on })
    } catch (err) {
      light.on = prev
      light.toggleError = err.message
    }
  }

  // Same optimistic-update-with-revert pattern as toggleLight. Dragging
  // brightness up implies the light is on, since a bulb reporting bri>0
  // while off wouldn't visually reflect the change until turned on.
  //
  // Unlike the toggle button, BrightnessSlider isn't disabled while a
  // request is in flight (that would fight the user mid-drag), so rapid
  // successive commits can leave overlapping PUTs in flight. Track the
  // latest request per light and only let a request revert/report an
  // error if it's still the latest one — otherwise an older request that
  // fails after a newer one already succeeded would stomp the newer,
  // already-applied value.
  const latestBrightnessRequest = new Map()

  async function setLightBrightness(lightId, pct) {
    const light = lights.find((l) => l.id === lightId)
    if (!light) return
    const prev = { on: light.on, brightness_pct: light.brightness_pct }
    const token = Symbol()
    latestBrightnessRequest.set(lightId, token)
    light.brightness_pct = pct
    light.on = true
    light.toggleError = null
    try {
      await putJson(`/api/lights/${lightId}/state`, { brightness_pct: pct, on: true })
    } catch (err) {
      if (latestBrightnessRequest.get(lightId) === token) {
        Object.assign(light, prev)
        light.toggleError = err.message
      }
    }
  }

  // Classic theme only (issue #77) — the other themes have no "all lights"
  // or "overall brightness" control, so these don't exist above this point.
  // Both loop the existing per-light endpoint rather than adding a bulk
  // backend route; toggleLight/setLightBrightness already carry their own
  // optimistic-update-with-revert per light, so Promise.all here is safe —
  // a single light's failure doesn't affect the others.
  async function allLightsOn(on) {
    await Promise.all(lights.map((light) => toggleLight(light.id, on)))
  }

  // Applies to every light currently on, not the whole fixture — mirrors
  // ZoneBrightnessSlider's turnOn distinction (see setZoneBrightness): an
  // off light isn't woken up just because the master slider moved.
  async function setOverallBrightness(pct) {
    await Promise.all(lights.filter((light) => light.on).map((light) => setLightBrightness(light.id, pct)))
  }

  // Same optimistic-update-with-revert-if-still-latest pattern as
  // setLightBrightness, tracked separately so an in-flight color request
  // isn't stomped by a color-temp request racing it (or vice versa).
  const latestColorRequest = new Map()
  const latestColorTempRequest = new Map()

  // transitionMs (optional) makes the bulb fade to the color over that long
  // instead of the bridge's default ~400 ms. Resolves to whether the request
  // succeeded — the failure is already surfaced on the light itself, so the
  // return value only exists for callers (the color cycle) that need to know.
  async function setLightColor(lightId, hex, transitionMs) {
    const light = lights.find((l) => l.id === lightId)
    if (!light) return false
    const prev = { on: light.on, color: light.color }
    const token = Symbol()
    latestColorRequest.set(lightId, token)
    light.color = hex
    light.on = true
    light.toggleError = null
    try {
      const body = { color: hex, on: true }
      if (transitionMs != null) body.transition_ms = transitionMs
      await putJson(`/api/lights/${lightId}/state`, body)
      return true
    } catch (err) {
      if (latestColorRequest.get(lightId) === token) {
        Object.assign(light, prev)
        light.toggleError = err.message
      }
      return false
    }
  }

  // Color and brightness in one request, so the bridge gets a single command
  // per bulb and both change together. Claims both latest-request guards and,
  // on failure, only reverts the fields no newer request has taken over.
  async function setLightColorAndBrightness(lightId, hex, pct) {
    const light = lights.find((l) => l.id === lightId)
    if (!light) return
    const { on, color, brightness_pct } = light
    const token = Symbol()
    latestColorRequest.set(lightId, token)
    latestBrightnessRequest.set(lightId, token)
    Object.assign(light, { on: true, color: hex, brightness_pct: pct, toggleError: null })
    try {
      await putJson(`/api/lights/${lightId}/state`, { color: hex, brightness_pct: pct, on: true })
    } catch (err) {
      const colorIsLatest = latestColorRequest.get(lightId) === token
      const brightnessIsLatest = latestBrightnessRequest.get(lightId) === token
      if (colorIsLatest) light.color = color
      if (brightnessIsLatest) light.brightness_pct = brightness_pct
      if (colorIsLatest && brightnessIsLatest) light.on = on
      if (colorIsLatest || brightnessIsLatest) light.toggleError = err.message
    }
  }

  async function setLightColorTemp(lightId, pct) {
    const light = lights.find((l) => l.id === lightId)
    if (!light) return
    const prev = { on: light.on, color_temp_pct: light.color_temp_pct }
    const token = Symbol()
    latestColorTempRequest.set(lightId, token)
    light.color_temp_pct = pct
    light.on = true
    light.toggleError = null
    try {
      await putJson(`/api/lights/${lightId}/state`, { color_temp_pct: pct, on: true })
      // Unlike setLightBrightness/setLightColor, the optimistic update above
      // only sets color_temp_pct — it can't also approximate the header
      // swatch's `color` (rendered from whatever colormode the bulb reports),
      // so that would otherwise sit stale until some other action happens to
      // refresh `lights`. Refetch to pick up the bridge's recomputed color.
      await refreshLights()
    } catch (err) {
      if (latestColorTempRequest.get(lightId) === token) {
        Object.assign(light, prev)
        light.toggleError = err.message
      }
    }
  }

  // Color bulbs control (issue #82) — normal theme only. Like the Classic
  // helpers above, these loop the existing per-light handlers rather than
  // adding a bulk backend route, so each bulb keeps its own optimistic
  // update/revert and a single failure doesn't affect the others. Both wake
  // off bulbs (setLightColor/setLightBrightness send on: true) — the bridge
  // rejects color changes on an off bulb anyway.
  let colorLights = $derived(lights.filter((light) => light.supports_color))

  // Random hue at full saturation and mid lightness, so results are vivid
  // rather than the muddy/washed-out colors a fully random RGB triple gives.
  //
  // `palette` narrows the hue to a family (issue #88): warm is reds through
  // yellows plus pinks, cool is greens/teals through blues and purples. Ranges
  // are [start, end) in degrees; warm starts below 0 so it wraps through red.
  const HUE_RANGES = {
    all: [0, 360],
    warm: [-30, 60],
    cool: [150, 270],
  }

  function randomVividColor(palette = 'all') {
    const [start, end] = HUE_RANGES[palette]
    const hue = (((start + Math.random() * (end - start)) % 360) + 360) % 360
    const f = (n) => {
      const k = (n + hue / 30) % 12
      const channel = 0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1))
      return Math.round(channel * 255)
        .toString(16)
        .padStart(2, '0')
    }
    return `#${f(0)}${f(8)}${f(4)}`
  }

  // The color the 'picked' palette varies around: the last one chosen in the
  // Color Bulbs picker, or the bulbs' own color if they've since been set to
  // match some other way (see baseColor).
  let pickedColor = $state(null)

  // What the bulbs are showing, if they're all on and match; otherwise null.
  let sharedColor = $derived(
    colorLights.length > 0 && colorLights.every((light) => light.on && light.color === colorLights[0].color)
      ? colorLights[0].color
      : null
  )

  // What the picker shows and a 'picked' action starts from; null until there
  // is one. A 'picked' cycle ignores sharedColor, since with a single bulb
  // that's just the current step and the palette would wander off.
  let baseColor = $derived(
    colorCycle.playing && colorCycle.palette === 'picked' ? pickedColor : (sharedColor ?? pickedColor)
  )

  // `palette` is a HUE_RANGES key or 'picked'.
  function randomPaletteColor(palette) {
    return palette === 'picked' ? randomSimilarColor(pickedColor) : randomVividColor(palette)
  }

  async function randomizeColorBulbs(palette = 'all') {
    if (palette === 'picked') pickedColor = baseColor
    await Promise.all(colorLights.map((light) => setLightColor(light.id, randomPaletteColor(palette))))
  }

  async function setColorBulbsBrightness(pct) {
    await Promise.all(colorLights.map((light) => setLightBrightness(light.id, pct)))
  }

  // One color and brightness on every color bulb. Stops the color cycle,
  // which would otherwise replace the chosen color on its next step — unless
  // it's cycling around the picked color, in which case it carries on around
  // the new one.
  async function setColorBulbsColor(hex, pct) {
    pickedColor = hex
    if (colorCycle.playing && colorCycle.palette === 'picked') {
      restartColorCycleStep()
      return
    }
    stopColorCycle()
    const run = colorCycleRun
    // Stopping only cancels the timer. Let requests already sent finish first,
    // or one could reach the bridge after ours and leave a random color.
    await colorCycleInFlight
    // The cycle was started again while waiting — the newer action wins.
    if (run !== colorCycleRun) return
    await Promise.all(colorLights.map((light) => setLightColorAndBrightness(light.id, hex, pct)))
  }

  // Color cycle (issue #85) — the Hue dynamic-scene "play" idea applied to
  // random colors: on each step every color bulb is told to fade to a fresh
  // random color over the whole step, so they glide continuously. Driven from
  // the browser (a timer), not the bridge, so it stops if this tab closes.
  // `speed` is 0-1 like a scene's, higher = faster; the step length runs from
  // 30 s at 0 down to 1 s at 1, geometrically so the slider feels even.
  const COLOR_CYCLE_SLOWEST_MS = 30000
  const COLOR_CYCLE_FASTEST_MS = 1000

  function colorCycleStepMs(speed) {
    return Math.round(COLOR_CYCLE_SLOWEST_MS * (COLOR_CYCLE_FASTEST_MS / COLOR_CYCLE_SLOWEST_MS) ** speed)
  }

  // `palette` is a HUE_RANGES key (issue #91), so the cycle can stay warm/cool,
  // or 'picked' to stay around pickedColor.
  let colorCycle = $state({ playing: false, speed: 0.5, palette: 'all' })
  let colorCycleTimer = null
  // Bumped on every start/stop so a step still awaiting the bridge after a
  // pause (or a pause + play) can tell it's stale and bail out.
  let colorCycleRun = 0
  // Settles once every cycle request sent so far has (steps can overlap on a
  // slow bridge). Never rejects, since setLightColor doesn't.
  let colorCycleInFlight = Promise.resolve()

  // wakeAll is only set for the first step after pressing play, which turns
  // every color bulb on like Randomize does. Later steps skip bulbs that are
  // off, since setLightColor sends on: true and would otherwise undo the user
  // switching a bulb off mid-cycle.
  async function colorCycleStep(run, wakeAll = false) {
    if (run !== colorCycleRun) return
    const stepMs = colorCycleStepMs(colorCycle.speed)
    // Schedule the next step before awaiting this one so request latency
    // doesn't stretch the interval and leave bulbs sitting on a finished fade.
    colorCycleTimer = setTimeout(() => colorCycleStep(run), stepMs)
    const targets = wakeAll ? colorLights : colorLights.filter((light) => light.on)
    const palette = colorCycle.palette
    const requests = Promise.all(
      targets.map((light) => setLightColor(light.id, randomPaletteColor(palette), stepMs))
    )
    colorCycleInFlight = Promise.all([colorCycleInFlight, requests]).then(() => {})
    const results = await requests
    // Individual failures already show on their light and the loop carries on;
    // only give up when nothing worked (bridge down, every color bulb off or gone).
    if (run === colorCycleRun && !results.some(Boolean)) stopColorCycle()
  }

  function startColorCycle() {
    if (colorCycle.playing) return
    if (colorCycle.palette === 'picked') pickedColor = baseColor
    colorCycle.playing = true
    colorCycleRun += 1
    colorCycleStep(colorCycleRun, true)
  }

  // Bulbs finish the fade already in progress and then hold that color.
  function stopColorCycle() {
    colorCycleRun += 1
    clearTimeout(colorCycleTimer)
    colorCycle.playing = false
  }

  function toggleColorCycle() {
    if (colorCycle.playing) stopColorCycle()
    else startColorCycle()
  }

  // Restart the step right away: the pending timer was sized for the old
  // speed, which at the slow end could be 30 s away, and a palette change
  // should be visible now rather than after the current fade.
  function restartColorCycleStep() {
    if (!colorCycle.playing) return
    clearTimeout(colorCycleTimer)
    // New run id so a step still awaiting the bridge from before the change
    // drops its result instead of racing the new step (quick palette flips).
    colorCycleRun += 1
    colorCycleStep(colorCycleRun)
  }

  function setColorCycleSpeed(speed) {
    colorCycle.speed = speed
    restartColorCycleStep()
  }

  function setColorCyclePalette(palette) {
    if (palette === 'picked') pickedColor = baseColor
    colorCycle.palette = palette
    restartColorCycleStep()
  }

  // The control is normal-theme-only and needs color bulbs; if either goes
  // away (switching to Classic, bulbs list emptied) the loop must not keep
  // running invisibly. Also stops it if the app is torn down.
  $effect(() => {
    if (colorLights.length === 0 || activeTheme?.id === 'classic') stopColorCycle()
  })
  $effect(() => stopColorCycle)

  // Which zone's "New Scene" dialog is open, if any (issue #30 — one button
  // per zone rather than a single global one).
  let createFormZone = $state(null)

  async function createScene(name, lightIds, groupId) {
    const scene = await postJson('/api/scenes', { name, light_ids: lightIds, group_id: groupId })
    scenes = [...scenes, scene]
  }

  // Whether the "Add to Favorites" dialog is open (issue #58's Favorites
  // footer button — same one-dialog-at-a-time shape as createFormZone).
  let addFavoriteFormOpen = $state(false)

  // addFavorites/removeFavorite can be triggered from independent controls
  // (the Add dialog, and a remove button on each favorited card) that
  // don't share an in-flight guard the way a single control's own
  // pending/submitting flag would. Without serializing, two overlapping
  // calls would each compute `updated` from the same stale id-list
  // snapshot, and whichever PUT resolves last would silently overwrite the
  // other's change (both locally and in the persisted config.yaml). Queuing
  // every mutation onto one promise chain ensures each only runs (and reads
  // the current ids) after the previous one has fully applied.
  let favoritesQueue = Promise.resolve()

  // `computeUpdated` maps the current { scene_ids, light_ids } to a partial
  // update containing only the lists to change (the backend leaves an
  // omitted list alone). Everything in one update goes out as a single PUT,
  // so it applies all-or-nothing.
  function queueFavoritesUpdate(computeUpdated) {
    const run = favoritesQueue.then(async () => {
      if (!favoritesLoaded) throw new Error("Favorites haven't loaded yet")
      const update = computeUpdated({ scene_ids: favoriteSceneIds, light_ids: favoriteLightIds })
      await putJson('/api/favorites', update)
      if (update.scene_ids) favoriteSceneIds = update.scene_ids
      if (update.light_ids) favoriteLightIds = update.light_ids
    })
    // Keep the chain alive even after a failed update — the caller below
    // still sees the rejection via `run`, but the *next* queued mutation
    // shouldn't be blocked forever by an earlier one's error.
    favoritesQueue = run.catch(() => {})
    return run
  }

  async function addFavorites(sceneIds, lightIds) {
    await queueFavoritesUpdate((current) => {
      const update = {}
      if (sceneIds.length > 0) update.scene_ids = [...new Set([...current.scene_ids, ...sceneIds])]
      if (lightIds.length > 0) update.light_ids = [...new Set([...current.light_ids, ...lightIds])]
      return update
    })
  }

  async function removeFavoriteScene(sceneId) {
    await queueFavoritesUpdate((current) => ({
      scene_ids: current.scene_ids.filter((id) => id !== sceneId),
    }))
  }

  async function removeFavoriteLight(lightId) {
    await queueFavoritesUpdate((current) => ({
      light_ids: current.light_ids.filter((id) => id !== lightId),
    }))
  }

  // Unlike toggleLight, there's no meaningful "prior value" to optimistically
  // set and revert for a one-shot action like activating a scene — just
  // surface a per-card error on failure. SceneCard guards against overlapping
  // double-click requests itself (same pattern as LightCard's toggle button).
  async function activateScene(sceneId, groupId) {
    const scene = scenes.find((s) => s.id === sceneId)
    if (!scene) return
    scene.activateError = null
    // Also clears any stale play/stop/speed error — a fresh activate makes
    // whatever previously failed there moot, and refreshScenes below is
    // about to report the current real state regardless.
    scene.playError = null
    try {
      await postJson(`/api/scenes/${sceneId}/activate`, { group_id: groupId })
      // Also resyncs playing/speed, not just lights: a recall can itself
      // start a dynamic animation for an auto_dynamic scene (see
      // refreshScenes), which this app has no way to predict client-side.
      await Promise.all([refreshLights(), refreshScenes()])
    } catch (err) {
      scene.activateError = err.message
    }
  }

  // Scenes in the same zone share the same bulbs, so there's no such thing
  // as a scene-specific brightness (issue #47) — this sets the zone's
  // brightness directly, independent of any scene. Errors are surfaced by
  // ZoneBrightnessSlider itself (it awaits this call), not stashed here.
  //
  // turnOn distinguishes two gestures that look the same (dragging the
  // slider up) but should behave differently: turnOn is only set when the
  // zone was fully off, where the drag is the explicit "turn the zone back
  // on" gesture and should apply to every light. Otherwise (some lights
  // already on) it's a plain brightness adjustment and must NOT force `on`
  // — the backend then only touches lights that are already on, leaving any
  // individually-off bulb in that zone alone rather than waking it up.
  async function setZoneBrightness(zoneId, pct, { turnOn = false } = {}) {
    await putJson(`/api/zones/${zoneId}/state`, { brightness_pct: pct, ...(turnOn ? { on: true } : {}) })
    await refreshLights()
  }

  async function setZoneOn(zoneId, on) {
    await putJson(`/api/zones/${zoneId}/state`, { on })
    await refreshLights()
  }

  // Play/stop/speed are dynamic-palette-only (CLIP v2) and don't affect the
  // v1-derived `lights` array the way activate/toggle do, so unlike
  // activateScene these don't refreshLights afterward — the resulting
  // per-color animation isn't representable in that model anyway.
  //
  // scene.playing/scene.speed are the bridge's own CLIP v2 status (see
  // hue_client.get_scenes) — not a client guess — so these optimistically
  // set them the same way toggleLight optimistically sets light.on, and
  // revert + surface scene.playError on failure. SceneCard reads
  // scene.playing/scene.speed directly rather than tracking its own copy.
  //
  // All three share one latest-request-wins guard, same pattern (and same
  // reason) as setLightBrightness's latestBrightnessRequest: they all touch
  // the same scene.playing/scene.speed fields, so e.g. a slow /play POST
  // failing after a since-succeeded speed drag must not revert that newer
  // speed — not just an older speed change racing a newer one.
  const latestSceneRequest = new Map()

  async function playScene(sceneId, speed) {
    const scene = scenes.find((s) => s.id === sceneId)
    if (!scene) return
    const prev = { playing: scene.playing, speed: scene.speed }
    const token = Symbol()
    latestSceneRequest.set(sceneId, token)
    scene.playing = true
    scene.speed = speed
    scene.playError = null
    try {
      await postJson(`/api/scenes/${sceneId}/play`, { speed })
    } catch (err) {
      if (latestSceneRequest.get(sceneId) === token) {
        Object.assign(scene, prev)
        scene.playError = err.message
      }
    }
  }

  async function stopScene(sceneId) {
    const scene = scenes.find((s) => s.id === sceneId)
    if (!scene) return
    const prev = scene.playing
    const token = Symbol()
    latestSceneRequest.set(sceneId, token)
    scene.playing = false
    scene.playError = null
    try {
      await postJson(`/api/scenes/${sceneId}/stop`, {})
    } catch (err) {
      if (latestSceneRequest.get(sceneId) === token) {
        scene.playing = prev
        scene.playError = err.message
      }
    }
  }

  async function setSceneSpeed(sceneId, speed) {
    const scene = scenes.find((s) => s.id === sceneId)
    if (!scene) return
    const prev = scene.speed
    const token = Symbol()
    latestSceneRequest.set(sceneId, token)
    scene.speed = speed
    try {
      await putJson(`/api/scenes/${sceneId}/speed`, { speed })
    } catch (err) {
      if (latestSceneRequest.get(sceneId) === token) {
        scene.speed = prev
        scene.playError = err.message
      }
    }
  }
</script>

{#if activeTheme?.id === 'classic'}
  <ClassicTheme
    {lights}
    {zones}
    {scenes}
    {themeId}
    {builtInThemes}
    onThemeChange={(id) => (themeId = id)}
    onToggleLight={toggleLight}
    onSetBrightness={setLightBrightness}
    onZoneOn={setZoneOn}
    onActivateScene={activateScene}
    onRefresh={() => Promise.all([loadLights(), loadScenes(), loadZones()])}
    onAllOn={() => allLightsOn(true)}
    onAllOff={() => allLightsOn(false)}
    onOverallBrightness={setOverallBrightness}
  />
{:else}
<main>
  <div class="page-header">
    <div>
      <h1>Hue Light Control</h1>
      <p class="subtitle">Bulbs and scenes on your local Hue bridge</p>
    </div>
    <div class="theme-picker">
      <label class="select-wrap">
        <span class="sr-only">Theme</span>
        <select bind:value={themeId} aria-label="Theme">
          {#each builtInThemes as theme (theme.id)}
            <option value={theme.id}>{theme.name}</option>
          {/each}
          {#if customThemes.length > 0}
            <optgroup label="Imported">
              {#each customThemes as theme (theme.id)}
                <option value={theme.id}>{theme.name}</option>
              {/each}
            </optgroup>
          {/if}
        </select>
      </label>
      {#if customThemes.some((t) => t.id === themeId)}
        <button
          type="button"
          onclick={() => deleteTheme(themeId)}
          disabled={deletingThemeId === themeId}
          aria-label="Delete current theme"
        >
          Delete
        </button>
      {/if}
      <button type="button" onclick={() => (importThemeFormOpen = true)}>+ Import</button>
    </div>
  </div>

  {#if themesError}
    <p class="error">
      Couldn't load imported themes ({themesError}).
      <button onclick={loadThemes}>Retry</button>
    </p>
  {/if}

  {#if importThemeFormOpen}
    <ImportThemeForm onImport={importTheme} onClose={() => (importThemeFormOpen = false)} />
  {/if}

  <div class="top-row">
    <section class="favorites-section">
      <div class="section-header">
        <button
          class="collapse-toggle"
          onclick={() => (favoritesCollapsed = !favoritesCollapsed)}
          aria-expanded={!favoritesCollapsed}
          aria-label={favoritesCollapsed ? 'Expand Favorites' : 'Collapse Favorites'}
        >
          <span class="chevron" class:collapsed={favoritesCollapsed}>▾</span>
        </button>
        <h2>Favorites</h2>
      </div>
      {#if addFavoriteFormOpen}
        <AddFavoriteForm
          sceneGroups={addFavoriteSceneGroups}
          lights={addFavoriteLights}
          onAdd={addFavorites}
          onClose={() => (addFavoriteFormOpen = false)}
        />
      {/if}
      {#if favoritesError}
        <p class="error">
          Couldn't load favorites ({favoritesError}).
          <button onclick={loadFavorites}>Retry</button>
        </p>
      {/if}
      {#if !favoritesCollapsed}
        {#if favoritesLoaded && !scenesLoading && !lightsLoading && favoriteScenes.length === 0 && favoriteLights.length === 0}
          <p class="hint">No favorites yet.</p>
        {/if}
        {#if favoriteScenes.length > 0 || favoriteLights.length > 0}
          <div class="grid">
            {#each favoriteLights as light (light.id)}
              <LightCard
                {light}
                onToggle={toggleLight}
                onBrightnessChange={setLightBrightness}
                onColorChange={setLightColor}
                onColorTempChange={setLightColorTemp}
                onRemoveFavorite={removeFavoriteLight}
              />
            {/each}
            {#each favoriteScenes as scene (scene.id)}
              <SceneCard
                {scene}
                onActivate={activateScene}
                onPlay={playScene}
                onStop={stopScene}
                onSpeedChange={setSceneSpeed}
                onRemoveFavorite={removeFavoriteScene}
              />
            {/each}
          </div>
        {/if}
        <div class="zone-group-footer">
          <button onclick={() => (addFavoriteFormOpen = true)} disabled={!favoritesLoaded}>+ Add</button>
        </div>
      {/if}
    </section>

    <!-- Gated only on colorLights, not the lights loading/error state: a
         refresh or failed refetch shouldn't unmount the control (losing its
         local state, or the Stop button while a color cycle is running) —
         `lights` keeps its last-known contents through both. -->
    {#if colorLights.length > 0}
      <div class="color-bulbs-panel">
        <ColorBulbsControl
          {colorLights}
          playing={colorCycle.playing}
          speed={colorCycle.speed}
          palette={colorCycle.palette}
          {baseColor}
          onRandomize={randomizeColorBulbs}
          onSetColor={setColorBulbsColor}
          onSetBrightness={setColorBulbsBrightness}
          onTogglePlay={toggleColorCycle}
          onSpeedChange={setColorCycleSpeed}
          onPaletteChange={setColorCyclePalette}
        />
      </div>
    {/if}
  </div>

  <div class="layout">
    <aside class="bulbs-panel" class:collapsed={bulbsCollapsed}>
      <div class="section-header">
        <h2>Bulbs</h2>
        <button
          class="collapse-toggle"
          onclick={() => (bulbsCollapsed = !bulbsCollapsed)}
          aria-expanded={!bulbsCollapsed}
          aria-label={bulbsCollapsed ? 'Expand bulbs panel' : 'Collapse bulbs panel'}
        >
          <span class="chevron" class:collapsed={bulbsCollapsed}>▾</span>
        </button>
      </div>
      {#if !bulbsCollapsed}
        {#if lightsLoading}
          <p>Loading bulbs…</p>
        {:else if lightsError}
          <p class="error">{lightsError}</p>
          <button onclick={loadLights}>Retry</button>
        {:else if lights.length === 0}
          <p>No bulbs found.</p>
        {:else}
          <div class="bulbs-list">
            {#each lights as light (light.id)}
              <LightCard
                {light}
                onToggle={toggleLight}
                onBrightnessChange={setLightBrightness}
                onColorChange={setLightColor}
                onColorTempChange={setLightColorTemp}
              />
            {/each}
          </div>
        {/if}
      {/if}
    </aside>

    <section class="scenes-section">
      <div class="section-header">
        <h2>Scenes</h2>
      </div>
      {#if createFormZone}
        <CreateSceneForm
          {lights}
          {zones}
          fixedZone={createFormZone}
          onCreate={createScene}
          onClose={() => (createFormZone = null)}
        />
      {/if}
      {#if scenesLoading || zonesLoading}
        <p>Loading scenes…</p>
      {:else if scenesError}
        <p class="error">{scenesError}</p>
        <button onclick={loadScenes}>Retry</button>
      {:else}
        {#if zonesError}
          <p class="error">
            Couldn't load zones ({zonesError}) — showing scenes ungrouped.
            <button onclick={loadZones}>Retry</button>
          </p>
        {/if}
        {#if zoneGroups.length === 0}
          <p>No scenes found.</p>
        {/if}
        {#each zoneGroups as group (group.id)}
          <div class="zone-group">
            <div class="zone-header">
              <button
                class="collapse-toggle"
                onclick={() => toggleGroupCollapsed(group.id)}
                aria-expanded={!isGroupCollapsed(group.id)}
                aria-label={isGroupCollapsed(group.id) ? `Expand ${group.name}` : `Collapse ${group.name}`}
              >
                <span class="chevron" class:collapsed={isGroupCollapsed(group.id)}>▾</span>
              </button>
              <h3>{group.name}</h3>
              {#if group.isZone}
                <ZoneBrightnessSlider zone={group} {lights} onSetBrightness={setZoneBrightness} onSetZoneOn={setZoneOn} />
              {/if}
            </div>
            {#if !isGroupCollapsed(group.id)}
              {#if group.scenes.length === 0}
                <p class="hint">No scenes in this zone yet.</p>
              {:else}
                <div class="grid">
                  {#each group.scenes as scene (scene.id)}
                    <SceneCard
                      {scene}
                      onActivate={activateScene}
                      onPlay={playScene}
                      onStop={stopScene}
                      onSpeedChange={setSceneSpeed}
                    />
                  {/each}
                </div>
              {/if}
              {#if group.isZone}
                <div class="zone-group-footer">
                  <button onclick={() => (createFormZone = group)}>+ New Scene</button>
                </div>
              {/if}
            {/if}
          </div>
        {/each}
      {/if}
    </section>
  </div>
</main>
{/if}

<style>
  .page-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }

  h1 {
    margin: 0;
    font-size: 1.75rem;
    letter-spacing: -0.02em;
  }

  .subtitle {
    margin: 0.3rem 0 0;
    color: var(--text-muted);
    font-size: 0.95rem;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
  }

  .theme-picker {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
  }

  /* Native select arrows sit in a fixed browser-drawn gutter that ignores
     padding-right, so widening the padding alone left the arrow flush
     against the pill's edge. appearance: none drops that native icon in
     favor of a mask-drawn chevron below, positioned with real spacing from
     the edge and colored via currentColor so it still follows the theme. */
  .select-wrap {
    position: relative;
    display: inline-flex;
  }

  .select-wrap::after {
    content: '';
    position: absolute;
    top: 50%;
    right: 0.9rem;
    width: 0.65rem;
    height: 0.65rem;
    transform: translateY(-50%);
    background: var(--text-muted);
    /* Safari requires the -webkit- prefix for CSS masks (no autoprefixer
       in this build) — without it the chevron silently fails to render
       there, worse than before since appearance: none below already
       removes Safari's native arrow. */
    -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E")
      center / contain no-repeat;
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E")
      center / contain no-repeat;
    pointer-events: none;
  }

  .theme-picker select {
    font: inherit;
    font-size: 0.85rem;
    padding: 0.35rem 2.3rem 0.35rem 0.9rem;
    min-width: 9rem;
    border-radius: var(--radius-pill);
    border: 1px solid var(--border);
    background: var(--surface-alt);
    color: inherit;
    appearance: none;
    -webkit-appearance: none;
  }

  .theme-picker button {
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    padding: 0.35rem 0.9rem;
    border-radius: var(--radius-pill);
    border: 1px solid var(--border);
    background: var(--surface-alt);
    color: inherit;
    cursor: pointer;
    transition: filter 0.15s ease;
  }

  .theme-picker button:hover {
    filter: brightness(0.95);
  }

  /* Favorites (flexible) with the Color Bulbs control as a fixed-width card
     to its right; same 18rem as the Bulbs column below. Favorites takes the
     full width when there are no color bulbs. */
  .top-row {
    display: flex;
    align-items: flex-start;
    gap: 2rem;
    margin-top: 2.5rem;
  }

  .favorites-section {
    flex: 1 1 auto;
    min-width: 0;
  }

  .color-bulbs-panel {
    flex: 0 0 18rem;
    min-width: 0;
    /* Line the card up with the Favorites cards rather than the Favorites
       heading: the heading row (1.75rem) plus its bottom margin (1.25rem). */
    margin-top: 3rem;
  }

  .favorites-section .section-header {
    justify-content: flex-start;
    margin-bottom: 1.25rem;
  }

  .favorites-section h2 {
    margin: 0;
    font-size: 1.15rem;
    letter-spacing: -0.01em;
  }

  .favorites-section .grid {
    align-items: start;
  }

  .layout {
    display: flex;
    align-items: flex-start;
    gap: 2rem;
    margin-top: 2.5rem;
  }

  .bulbs-panel {
    flex: 0 0 18rem;
    min-width: 0;
  }

  .bulbs-panel.collapsed {
    flex-basis: auto;
  }

  .scenes-section {
    flex: 1 1 auto;
    min-width: 0;
  }

  @media (max-width: 55rem) {
    .layout,
    .top-row {
      flex-direction: column;
    }

    /* Stretch so Favorites fills the row like the Color Bulbs card, instead
       of shrink-wrapping its content. */
    .top-row {
      align-items: stretch;
    }

    .color-bulbs-panel {
      flex-basis: auto;
      width: 100%;
      margin-top: 0;
    }

    .bulbs-panel {
      flex-basis: auto;
      width: 100%;
    }
  }

  .bulbs-panel h2,
  .scenes-section h2 {
    margin: 0 0 1.25rem;
    font-size: 1.15rem;
    letter-spacing: -0.01em;
  }

  .bulbs-panel .section-header {
    margin-bottom: 1.25rem;
  }

  .bulbs-panel .section-header h2 {
    margin-bottom: 0;
  }

  .collapse-toggle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    border-radius: var(--radius-pill);
    border: 1px solid var(--border);
    background: var(--surface-alt);
    color: inherit;
    cursor: pointer;
    transition: filter 0.15s ease;
  }

  .collapse-toggle:hover {
    filter: brightness(0.95);
  }

  .chevron {
    display: inline-block;
    transition: transform 0.15s ease;
  }

  .chevron.collapsed {
    transform: rotate(-90deg);
  }

  .bulbs-list {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  .zone-group-footer button {
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    padding: 0.4rem 0.9rem;
    border-radius: var(--radius-pill);
    border: 1px solid var(--border);
    background: var(--surface-alt);
    color: inherit;
    cursor: pointer;
    transition: filter 0.15s ease;
  }

  .zone-group-footer button:hover:not(:disabled) {
    filter: brightness(0.95);
  }

  .zone-group-footer button:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
    gap: 1rem;
  }

  .zone-group {
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface-alt);
    padding: 1.25rem;
  }

  .zone-group + .zone-group {
    margin-top: 1.5rem;
  }

  .zone-header {
    display: flex;
    align-items: center;
    gap: 1.5rem;
    margin-bottom: 0.75rem;
  }

  .zone-header h3 {
    margin: 0;
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .zone-group-footer {
    display: flex;
    justify-content: flex-end;
    margin-top: 1rem;
  }

  .hint {
    font-size: 0.85rem;
    color: var(--text-muted);
    margin: 0;
  }

  .error {
    color: var(--error-text);
  }
</style>
