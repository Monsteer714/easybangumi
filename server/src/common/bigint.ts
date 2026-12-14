export function installBigIntJson(): void {
  const prototype = BigInt.prototype as unknown as { toJSON?: () => string }
  if (!prototype.toJSON)
    prototype.toJSON = function toJSON() {
      return this.toString()
    }
}
