// scripts/package-release.sh refuses a bundle unless the binary records that "transfer" was switched off.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const script = join(__dirname, '../scripts/package-release.sh')
const dir = mkdtempSync(join(tmpdir(), 'dk-pkg-'))
function check(content: string): { code: number; out: string } {
  const bin = join(dir, `bin-${Math.random().toString(36).slice(2)}`)
  writeFileSync(bin, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(content), Buffer.from([0, 0])]))
  try {
    return { code: 0, out: execFileSync('bash', [script, '--check-binary', bin], { encoding: 'utf8' }) }
  } catch (e: any) {
    return { code: e.status, out: String(e.stdout) }
  }
}

describe('package-release: transfer must be switched off (2.1.0)', () => {
  it('refuses a bundle built with nothing switched off', () => {
    const r = check('dk-bundle-off-features=[]')
    expect(r.code).toBe(5)
    expect(r.out).toMatch(/REFUSED.*'transfer' switched on/)
  })
  it('refuses a bundle with other features off but transfer on', () => {
    expect(check('dk-bundle-off-features=[archive,news]').code).toBe(5)
    expect(check('dk-bundle-off-features=[transfers]').code).toBe(5)
  })
  it('refuses a binary without the record', () => {
    expect(check('no record here').code).toBe(5)
    expect(check('dk-bundle-off-features=[unknown]').code).toBe(5)
  })
  it('accepts transfer switched off, alone or with others', () => {
    expect(check('dk-bundle-off-features=[transfer]').code).toBe(0)
    expect(check('dk-bundle-off-features=[archive,transfer]').code).toBe(0)
  })
})
