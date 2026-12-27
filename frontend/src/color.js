// How far a "similar" color may stray from the one it's based on: degrees of
// hue either side, and saturation (0-1) either side.
const SIMILAR_HUE_SPREAD = 30
const SIMILAR_SATURATION_SPREAD = 0.1

// Below this saturation a color reads as white and its hue is meaningless.
const WHITE_MAX_SATURATION = 0.08

// The ends of the range that whites vary across.
const WARM_WHITE = [255, 214, 165]
const COOL_WHITE = [200, 222, 255]

function toHex(channels) {
  return '#' + channels.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')
}

function hexToRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

// Hue in degrees and saturation 0-1, as in HSV rather than HSL because
// HSL calls near-white tints fully saturated.
function rgbToHueSat([r, g, b]) {
  const max = Math.max(r, g, b)
  const range = max - Math.min(r, g, b)
  if (range === 0) return [0, 0]
  let sector
  if (max === r) sector = (g - b) / range
  else if (max === g) sector = (b - r) / range + 2
  else sector = (r - g) / range + 4
  return [(sector * 60 + 360) % 360, range / max]
}

function hueSatToRgb([h, s]) {
  return [5, 3, 1].map((n) => {
    const k = (n + h / 60) % 6
    return 255 - 255 * s * Math.max(0, Math.min(k, 4 - k, 1))
  })
}

function randomOffset(spread) {
  return (Math.random() * 2 - 1) * spread
}

// A random color close to `hex`: a neighboring hue at about the same
// saturation, so pastels stay pastel. Whites and grays have no hue to vary,
// so they give a random warm-to-cool white instead. Always at full value:
// bulbs only take hue and saturation from a color (brightness is separate),
// and a dark color has too few distinct shades to vary.
export function randomSimilarColor(hex) {
  const [h, s] = rgbToHueSat(hexToRgb(hex))
  if (s < WHITE_MAX_SATURATION) {
    const amount = Math.random()
    const tint = Math.random() < 0.5 ? WARM_WHITE : COOL_WHITE
    return toHex(tint.map((c) => 255 + (c - 255) * amount))
  }
  const hue = (h + randomOffset(SIMILAR_HUE_SPREAD) + 360) % 360
  const saturation = Math.min(1, Math.max(WHITE_MAX_SATURATION, s + randomOffset(SIMILAR_SATURATION_SPREAD)))
  return toHex(hueSatToRgb([hue, saturation]))
}

// The same color to the eye, but a different value. A color input fires no
// change event when the user picks the value it already holds; showing a
// nudged value lets them pick that exact color again.
export function nudgeColor(hex) {
  return toHex(hexToRgb(hex).map((c, i) => (i === 2 ? c ^ 1 : c)))
}
