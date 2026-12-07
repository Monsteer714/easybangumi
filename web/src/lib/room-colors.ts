const AVATAR_COLORS = [
  '#ff7aa8',
  '#f2c879',
  '#5fe3d0',
  '#b79cff',
  '#ff9e7a',
  '#8ec5ff',
  '#ffb1c8',
  '#9de28b',
]

export function roomUserColor(name: string): string {
  let hash = 0
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? AVATAR_COLORS[0]
}
